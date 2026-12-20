import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';

import '../models/offline_sample.dart';
import 'api_service.dart';
import 'lab_code.dart';

/// The phone's copy of every live sample, so a preparator can keep working with
/// no signal or with the server down: check a barcode, find a sample by its
/// Lab Code, fill in a Sample ID, move it on, weigh it.
///
/// Built to stay out of the way on a phone holding thousands of samples:
///
/// - a file of its own, never SharedPreferences, which reads everything it
///   holds into memory every time the app starts;
/// - decoded and encoded on another isolate, so the screen never stutters;
/// - read once, when first needed, then answered from maps in memory;
/// - after the first download, only what changed is asked for (`since`), at
///   most every two minutes, in the background.
class OfflinePackService {
  OfflinePackService._();

  static const _fileName = 'offline_pack.json';

  /// The least time between two refreshes that were not asked for outright.
  static const refreshGap = Duration(minutes: 2);

  /// How old the last whole download may get before another is asked for.
  static const fullEvery = Duration(hours: 24);

  /// Where the file lives. A test points it at a temporary folder.
  @visibleForTesting
  static Future<Directory> Function() directory = getApplicationSupportDirectory;

  /// Asks the server for the pack: whole with a null `since`, else what
  /// changed after it. A test answers it itself.
  static Future<Map<String, dynamic>> Function(String? since) fetch =
      ApiService.instance.getOfflinePack;

  static _Pack? _pack;
  static Future<_Pack>? _loading;
  static DateTime? _lastAttempt;
  static Future<bool>? _refreshing;

  /// Changes run one after another, so a save never undoes another's. Null
  /// when nothing has run yet: the first change starts its own chain, in the
  /// zone it was called from.
  static Future<void>? _tail;

  static Future<T> _serial<T>(Future<T> Function() change) {
    final run = (_tail ?? Future<void>.value()).then((_) => change());
    _tail = run.then<void>((_) {}, onError: (Object _) {});
    return run;
  }

  static Future<File> _file() async => File('${(await directory()).path}/$_fileName');

  static Future<_Pack> _load() {
    final pack = _pack;
    if (pack != null) return Future.value(pack);
    return _loading ??= () async {
      try {
        final file = await _file();
        if (!await file.exists()) return _pack = _Pack.empty();
        final path = file.path;
        // Decoded away from the screen: a big pack takes a moment to parse.
        final raw = await Isolate.run(
          () => jsonDecode(File(path).readAsStringSync()),
        );
        return _pack = _Pack.fromJson(raw);
      } catch (_) {
        // Unreadable: start empty, and the next refresh asks for it whole.
        return _pack = _Pack.empty();
      } finally {
        _loading = null;
      }
    }();
  }

  static Future<void> _save(_Pack pack) async {
    try {
      final file = await _file();
      final data = pack.toJson();
      final text = await Isolate.run(() => jsonEncode(data));
      // Written beside it, then swapped in: a phone switched off halfway
      // leaves the old file whole rather than half a new one.
      final temp = File('${file.path}.tmp');
      await temp.writeAsString(text, flush: true);
      await temp.rename(file.path);
    } catch (_) {
      // Kept in memory still: a full or failing disk must not lose the save
      // the preparator just made. The next save tries the file again.
    }
  }

  /// The sample with this barcode, or null when the phone has none.
  static Future<OfflineSample?> find(String sampleCode) async =>
      (await _load()).samples[sampleCode];

  /// The barcode of the sample with this Lab Code, or null when unknown.
  static Future<String?> sampleCodeForLabCode(String labCode) async =>
      (await _load()).byLabCode[labCode];

  /// Other samples already holding [sampleIdent], for warning of a clash
  /// before the server can be asked.
  static Future<List<OfflineSample>> holdersOf(
    String sampleIdent, {
    required String except,
  }) async {
    final pack = await _load();
    return pack.samples.values
        .where(
          (sample) =>
              sample.sampleIdent == sampleIdent && sample.sampleCode != except,
        )
        .toList();
  }

  /// Keeps what this phone just did to a sample, before the server has it.
  static Future<void> put(OfflineSample sample) => _serial(() async {
    final pack = await _load();
    pack.put(sample);
    await _save(pack);
  });

  /// Gives a Lab Code with no signal: the shift day [at] falls in, and the
  /// next number after the highest the server had given that day and the
  /// highest this phone has given since. The server keeps it if it is still
  /// free when it arrives, and gives the next free one otherwise.
  static Future<String> takeLabCode(DateTime at) => _serial(() async {
    final pack = await _load();
    final day = shiftDayOf(at);
    final last = [
      pack.labCodeLast[day] ?? 0,
      pack.localLast[day] ?? 0,
    ].reduce((a, b) => a > b ? a : b);
    final next = last + 1;
    pack.localLast[day] = next;
    await _save(pack);
    return formatLabCode(day, next);
  });

  /// Brings the copy up to date from the server. Quiet: false when the
  /// server could not be asked, which is the normal state with no signal.
  ///
  /// At most every [refreshGap] unless [force]; the whole pack when there is
  /// none yet or the last whole one is older than [fullEvery].
  static Future<bool> refresh({bool force = false}) {
    final running = _refreshing;
    if (running != null) return running;
    final last = _lastAttempt;
    if (!force && last != null && DateTime.now().difference(last) < refreshGap) {
      return Future.value(false);
    }
    _lastAttempt = DateTime.now();
    return _refreshing = _refresh().whenComplete(() => _refreshing = null);
  }

  static Future<bool> _refresh() async {
    final pack = await _load();
    final fullAt = pack.fullAt;
    final whole = pack.since == null ||
        fullAt == null ||
        DateTime.now().difference(fullAt) > fullEvery;
    final Map<String, dynamic> answer;
    try {
      answer = await fetch(whole ? null : pack.since);
    } catch (_) {
      return false;
    }
    await _serial(() async {
      final current = await _load();
      current.apply(answer);
      await _save(current);
    });
    return true;
  }

  /// Forgets the copy: on signing out.
  static Future<void> clear() => _serial(() async {
    _pack = _Pack.empty();
    _lastAttempt = null;
    try {
      final file = await _file();
      if (await file.exists()) await file.delete();
    } catch (_) {
      // Nothing to forget, or nowhere to forget it from.
    }
  });

  /// Drops what is in memory, so the next read comes from the file. Tests.
  @visibleForTesting
  static void resetForTest() {
    _pack = null;
    _loading = null;
    _lastAttempt = null;
    _refreshing = null;
    _tail = null;
  }
}

class _Pack {
  _Pack({
    required this.samples,
    required this.labCodeLast,
    required this.localLast,
    this.since,
    this.fullAt,
  }) {
    for (final sample in samples.values) {
      final code = sample.labCode;
      if (code != null) byLabCode[code] = sample.sampleCode;
    }
  }

  factory _Pack.empty() =>
      _Pack(samples: {}, labCodeLast: {}, localLast: {});

  final Map<String, OfflineSample> samples;
  final Map<String, String> byLabCode = {};

  /// The server's highest Lab Code number per recent shift day.
  final Map<String, int> labCodeLast;

  /// The highest this phone has given per shift day, with no signal.
  final Map<String, int> localLast;

  /// The server's `generatedAt` of the last answer: what to ask `since`.
  String? since;
  DateTime? fullAt;

  static Map<String, int> _numbers(Object? json) => {
    if (json is Map)
      for (final entry in json.entries)
        if (entry.key is String && entry.value is num)
          entry.key as String: (entry.value as num).toInt(),
  };

  factory _Pack.fromJson(Object? json) {
    if (json is! Map) return _Pack.empty();
    final raw = json['samples'];
    final samples = <String, OfflineSample>{};
    if (raw is List) {
      for (final item in raw) {
        final sample = OfflineSample.tryFromJson(item);
        if (sample != null) samples[sample.sampleCode] = sample;
      }
    }
    return _Pack(
      samples: samples,
      labCodeLast: _numbers(json['labCodeLast']),
      localLast: _numbers(json['localLast']),
      since: json['since'] is String ? json['since'] as String : null,
      fullAt: DateTime.tryParse(json['fullAt'] as String? ?? ''),
    );
  }

  Map<String, dynamic> toJson() => {
    'since': since,
    'fullAt': fullAt?.toIso8601String(),
    'labCodeLast': labCodeLast,
    'localLast': localLast,
    'samples': [for (final sample in samples.values) sample.toJson()],
  };

  void put(OfflineSample sample) {
    final before = samples[sample.sampleCode]?.labCode;
    if (before != null && byLabCode[before] == sample.sampleCode) {
      byLabCode.remove(before);
    }
    samples[sample.sampleCode] = sample;
    final code = sample.labCode;
    if (code != null) byLabCode[code] = sample.sampleCode;
  }

  void _remove(String sampleCode) {
    final gone = samples.remove(sampleCode);
    final code = gone?.labCode;
    if (code != null && byLabCode[code] == sampleCode) byLabCode.remove(code);
  }

  /// Takes in a server answer: whole, or what changed.
  void apply(Map<String, dynamic> answer) {
    final full = answer['full'] == true;
    if (full) {
      samples.clear();
      byLabCode.clear();
      fullAt = DateTime.now();
    }
    final raw = answer['samples'];
    if (raw is List) {
      for (final item in raw) {
        final sample = OfflineSample.tryFromJson(item);
        if (sample != null) put(sample);
      }
    }
    final removed = answer['removed'];
    if (removed is List) {
      for (final code in removed.whereType<String>()) {
        _remove(code);
      }
    }
    labCodeLast
      ..clear()
      ..addAll(_numbers(answer['labCodeLast']));
    // The phone's own numbers for days the server has caught up on are done
    // with; days it has not are kept, so a code is never given twice.
    localLast.removeWhere(
      (day, number) => number <= (labCodeLast[day] ?? 0) || !_recent(day),
    );
    final generatedAt = answer['generatedAt'];
    if (generatedAt is String) since = generatedAt;
  }

  /// Within the last week, as a `yyyyMMdd` shift day.
  static bool _recent(String day) {
    if (day.length != 8) return false;
    final parsed = DateTime.tryParse(
      '${day.substring(0, 4)}-${day.substring(4, 6)}-${day.substring(6, 8)}',
    );
    return parsed != null &&
        DateTime.now().difference(parsed) < const Duration(days: 7);
  }
}
