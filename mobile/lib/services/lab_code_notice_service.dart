import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

/// A Lab Code the phone gave with no signal that the server could not keep:
/// somebody else had taken the number meanwhile, so the sample was given the
/// next free one of that day. The preparator is told, so a label or a note
/// carrying the phone's code can be put right.
class LabCodeNotice {
  const LabCodeNotice({
    required this.sampleCode,
    required this.given,
    required this.kept,
  });

  final String sampleCode;

  /// The code the phone gave.
  final String given;

  /// The code the server gave instead.
  final String kept;

  Map<String, dynamic> toJson() => {
    'sampleCode': sampleCode,
    'given': given,
    'kept': kept,
  };

  static LabCodeNotice? tryFromJson(Object? json) {
    if (json is! Map) return null;
    final sampleCode = json['sampleCode'];
    final given = json['given'];
    final kept = json['kept'];
    if (sampleCode is! String || given is! String || kept is! String) {
      return null;
    }
    return LabCodeNotice(sampleCode: sampleCode, given: given, kept: kept);
  }
}

/// The notices not yet read and dismissed. Few and small: SharedPreferences.
class LabCodeNoticeService {
  static const _key = 'atara_lab_code_notices';

  static Future<List<LabCodeNotice>> getAll() async {
    final prefs = await SharedPreferences.getInstance();
    return [
      for (final item in prefs.getStringList(_key) ?? const <String>[])
        ?_decode(item),
    ];
  }

  static LabCodeNotice? _decode(String item) {
    try {
      return LabCodeNotice.tryFromJson(jsonDecode(item));
    } catch (_) {
      return null;
    }
  }

  static Future<void> add(LabCodeNotice notice) async {
    final notices = await getAll()
      ..removeWhere((each) => each.sampleCode == notice.sampleCode)
      ..add(notice);
    await _save(notices);
  }

  static Future<void> dismiss(String sampleCode) async {
    final notices = await getAll()
      ..removeWhere((each) => each.sampleCode == sampleCode);
    await _save(notices);
  }

  static Future<void> _save(List<LabCodeNotice> notices) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setStringList(_key, [
      for (final notice in notices) jsonEncode(notice.toJson()),
    ]);
  }
}
