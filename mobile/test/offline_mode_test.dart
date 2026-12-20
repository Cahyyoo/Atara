import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:atara/models/pending_scan.dart';
import 'package:atara/models/user_model.dart';
import 'package:atara/services/api_exception.dart';
import 'package:atara/services/api_service.dart';
import 'package:atara/services/barcode_check.dart';
import 'package:atara/services/lab_code.dart';
import 'package:atara/services/lab_code_notice_service.dart';
import 'package:atara/services/offline_pack_service.dart';
import 'package:atara/services/pending_scan_service.dart';
import 'package:atara/services/scan_sync_service.dart';
import 'package:atara/services/session_service.dart';

/// Working with no signal, or with the server down: what the phone keeps of
/// every live sample, the Lab Codes it gives, the saves it queues, and the
/// order it sends them in once the server answers again.

class _Server implements HttpClientAdapter {
  _Server(this.answer);

  final Future<ResponseBody> Function(RequestOptions options) answer;
  final List<RequestOptions> requests = [];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) {
    requests.add(options);
    return answer(options);
  }

  @override
  void close({bool force = false}) {}
}

ResponseBody _json(int status, Object body) => ResponseBody.fromString(
  jsonEncode(body),
  status,
  headers: {
    Headers.contentTypeHeader: [Headers.jsonContentType],
  },
);

const _preparator = UserModel(
  id: 'op-1',
  name: 'Preparator Satu',
  email: 'op@atara.local',
  role: UserRole.preparator,
);

/// Today's shift day: recent, so the pack keeps the phone's own numbers.
final _today = shiftDayOf(DateTime.now());

Map<String, dynamic> _entry(String code, {String? labCode, String? ident}) => {
  'sampleCode': code,
  'labRecordId': 'lr-$code',
  'labCode': labCode,
  'sampleIdent': ident,
  'stageId': 'st-1',
  'stageKey': 'RECEIVED',
};

/// What the scan endpoint answers with.
const _sample = {
  'id': 'id-1',
  'sampleCode': 'SMPL-2026-00001',
  'status': 'IN_PROGRESS',
  'createdBy': {'id': 'u', 'name': 'Admin'},
  'updatedAt': '2026-12-18T01:00:00.000Z',
  'logs': <Object>[],
};

PendingScan _edit(
  String id,
  String kind, {
  String sampleCode = 'SMPL-2026-00001',
  Map<String, dynamic>? payload,
  DateTime? at,
}) => PendingScan(
  id: id,
  sampleCode: sampleCode,
  stageId: kind == PendingScan.kindIdentity
      ? PendingScan.identityKey
      : PendingScan.weightsKey,
  stageName: kind,
  queuedAt: at ?? DateTime(2026, 12, 18, 9),
  preparatorId: _preparator.id,
  kind: kind,
  payload: payload,
);

void main() {
  late Directory folder;
  late HttpClientAdapter realAdapter;

  setUpAll(() => realAdapter = ApiService.instance.httpClientAdapter);

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    ApiService.clientDeviceReader = () async => null;
    await SessionService.saveSession('token-1', _preparator);
    folder = await Directory.systemTemp.createTemp('atara_pack_');
    OfflinePackService.directory = () async => folder;
    OfflinePackService.resetForTest();
  });

  tearDown(() async {
    ApiService.instance.httpClientAdapter = realAdapter;
    ApiService.clientDeviceReader = null;
    OfflinePackService.resetForTest();
    OfflinePackService.directory =
        () async => throw UnsupportedError('no folder in tests');
    OfflinePackService.fetch = ApiService.instance.getOfflinePack;
    await folder.delete(recursive: true);
  });

  group('a server that cannot be reached', () {
    test('no answer, or a 5xx, is the same as no signal', () {
      for (final status in [null, 500, 502, 503, 504]) {
        expect(
          ApiException('x', statusCode: status).isServerUnavailable,
          isTrue,
          reason: '$status',
        );
      }
    });

    test('a refusal from a server that answered is not', () {
      for (final status in [400, 401, 403, 404, 409]) {
        expect(
          ApiException('x', statusCode: status).isServerUnavailable,
          isFalse,
          reason: '$status',
        );
      }
    });
  });

  group('the offline pack', () {
    test('is found by barcode and by Lab Code, and kept on disk', () async {
      OfflinePackService.fetch = (since) async => {
        'generatedAt': '2026-12-18T01:00:00.000Z',
        'full': true,
        'samples': [
          _entry('SMPL-1', labCode: 'SPR.QLAB.20261218.001', ident: 'A/1'),
          _entry('SMPL-2'),
        ],
        'removed': <String>[],
        'labCodeLast': {_today: 4},
      };

      expect(await OfflinePackService.refresh(force: true), isTrue);
      expect((await OfflinePackService.find('SMPL-2'))?.labCode, isNull);
      expect(
        await OfflinePackService.sampleCodeForLabCode('SPR.QLAB.20261218.001'),
        'SMPL-1',
      );

      // A fresh start reads it back from the file.
      OfflinePackService.resetForTest();
      expect((await OfflinePackService.find('SMPL-1'))?.sampleIdent, 'A/1');
    });

    test('after the first download only what changed is asked for', () async {
      final asked = <String?>[];
      var answer = <String, dynamic>{
        'generatedAt': '2026-12-18T01:00:00.000Z',
        'full': true,
        'samples': [_entry('SMPL-1'), _entry('SMPL-2')],
        'labCodeLast': <String, int>{},
      };
      OfflinePackService.fetch = (since) async {
        asked.add(since);
        return answer;
      };
      await OfflinePackService.refresh(force: true);

      answer = {
        'generatedAt': '2026-12-18T02:00:00.000Z',
        'full': false,
        'samples': [_entry('SMPL-3')],
        'removed': ['SMPL-1'],
        'labCodeLast': <String, int>{},
      };
      await OfflinePackService.refresh(force: true);

      expect(asked, [null, '2026-12-18T01:00:00.000Z']);
      expect(await OfflinePackService.find('SMPL-1'), isNull, reason: 'removed');
      expect(await OfflinePackService.find('SMPL-2'), isNotNull, reason: 'kept');
      expect(await OfflinePackService.find('SMPL-3'), isNotNull, reason: 'added');
    });

    test('a file that cannot be read starts empty instead of failing', () async {
      await File('${folder.path}/offline_pack.json').writeAsString('{not json');

      expect(await OfflinePackService.find('SMPL-1'), isNull);
    });

    test('no signal leaves the copy as it was and says so', () async {
      OfflinePackService.fetch = (since) async =>
          throw const ApiException('offline', kind: ApiErrorKind.unreachable);

      expect(await OfflinePackService.refresh(force: true), isFalse);
    });
  });

  group('looking a sample up with the server down', () {
    setUp(() async {
      OfflinePackService.fetch = (since) async => {
        'generatedAt': '2026-12-18T01:00:00.000Z',
        'full': true,
        'samples': [
          _entry('SMPL-1', labCode: 'SPR.QLAB.20261218.001', ident: 'A/1'),
          _entry('SMPL-2'),
        ],
        'labCodeLast': <String, int>{},
      };
      await OfflinePackService.refresh(force: true);
      ApiService.instance.httpClientAdapter = _Server(
        (options) async => _json(503, {'success': false, 'error': 'down'}),
      );
    });

    test('Cek Barcode answers from the phone\'s copy', () async {
      final known = await checkBarcode('SMPL-1');
      expect(known.state, BarcodeCheckState.hasIdent);
      expect(known.sampleIdent, 'A/1');
      expect(known.displayCode, 'SPR.QLAB.20261218.001');

      expect(
        (await checkBarcode('SMPL-2')).state,
        BarcodeCheckState.noIdent,
      );
      // Never seen: taken as a new sample, for the server to check later.
      expect(
        (await checkBarcode('SMPL-9')).state,
        BarcodeCheckState.offline,
      );
    });

    test('a typed Lab Code finds its sample', () async {
      final sample = await ApiService.instance.getSampleByCode(
        'SPR.QLAB.20261218.001',
      );
      expect(sample.sampleCode, 'SMPL-1');
      expect(sample.isFromCache, isTrue);
    });
  });

  group('a Lab Code given on the phone', () {
    test('carries on from the server\'s last number, then its own', () async {
      OfflinePackService.fetch = (since) async => {
        'generatedAt': '2026-12-18T01:00:00.000Z',
        'full': true,
        'samples': <Object>[],
        'labCodeLast': {_today: 4},
      };
      await OfflinePackService.refresh(force: true);

      final now = DateTime.now();
      expect(await OfflinePackService.takeLabCode(now), formatLabCode(_today, 5));
      expect(await OfflinePackService.takeLabCode(now), formatLabCode(_today, 6));

      // Remembered across a restart, so a number is never given twice.
      OfflinePackService.resetForTest();
      expect(await OfflinePackService.takeLabCode(now), formatLabCode(_today, 7));
    });

    test('starts at 001 on a day the server has given none', () async {
      expect(
        await OfflinePackService.takeLabCode(DateTime.now()),
        formatLabCode(_today, 1),
      );
    });
  });

  group('a Sample ID saved twice before it is sent', () {
    test('is one item: the latest parts, every sub, the first code and time',
        () async {
      await PendingScanService.putEdit(
        _edit(
          'e-1',
          PendingScan.kindIdentity,
          at: DateTime(2026, 12, 18, 8),
          payload: {
            'placeId': 'p1',
            'labCode': 'SPR.QLAB.20261218.005',
            'subs': ['(1)'],
          },
        ),
      );
      await PendingScanService.putEdit(
        _edit(
          'e-2',
          PendingScan.kindIdentity,
          at: DateTime(2026, 12, 18, 10),
          payload: {'placeId': 'p2', 'subs': ['(2)']},
        ),
      );

      final queue = await PendingScanService.getAll();
      expect(queue, hasLength(1));
      final item = queue.single;
      expect(item.id, 'e-1');
      expect(item.queuedAt, DateTime(2026, 12, 18, 8), reason: 'when received');
      expect(item.payload?['placeId'], 'p2');
      expect(item.payload?['labCode'], 'SPR.QLAB.20261218.005');
      expect(item.payload?['subs'], ['(1)', '(2)']);
    });

    test('saved again after a refusal goes back in line', () async {
      await PendingScanService.putEdit(_edit('e-1', PendingScan.kindIdentity));
      await PendingScanService.markFailed('e-1', 'Sample ID sudah dipakai.');

      await PendingScanService.putEdit(
        _edit('e-2', PendingScan.kindIdentity, payload: {'placeId': 'p9'}),
      );

      final item = (await PendingScanService.getAll()).single;
      expect(item.hasFailed, isFalse);
      expect(item.payload?['placeId'], 'p9');
    });

    test('a stage move is never folded into it', () async {
      await PendingScanService.putEdit(_edit('e-1', PendingScan.kindIdentity));
      await PendingScanService.add(
        PendingScan(
          id: 's-1',
          sampleCode: 'SMPL-2026-00001',
          stageId: 'st-2',
          stageName: 'PREP BASAH',
          queuedAt: DateTime(2026, 12, 18, 9),
          preparatorId: _preparator.id,
        ),
      );

      expect(await PendingScanService.getAll(), hasLength(2));
    });
  });

  group('sending the queue', () {
    Future<void> queueAll() async {
      // Queued in the "wrong" order on purpose.
      await PendingScanService.putEdit(
        _edit('w-1', PendingScan.kindWeights, payload: {'wp': 10, 'w0': 110}),
      );
      await PendingScanService.add(
        PendingScan(
          id: 's-1',
          sampleCode: 'SMPL-2026-00001',
          stageId: 'st-2',
          stageName: 'PREP BASAH',
          queuedAt: DateTime(2026, 12, 18, 9, 30),
          preparatorId: _preparator.id,
        ),
      );
      await PendingScanService.putEdit(
        _edit(
          'i-1',
          PendingScan.kindIdentity,
          payload: {'placeId': 'p1', 'labCode': 'SPR.QLAB.20261218.005'},
        ),
      );
    }

    test('sends the Sample ID, then the stage, then the MC, with their times',
        () async {
      await queueAll();
      final server = _Server((options) async {
        if (options.path.endsWith('/identity')) {
          return _json(200, {
            'success': true,
            'data': {
              'sampleIdent': 'A/1',
              'labRecord': {'id': 'lr-1', 'labCode': 'SPR.QLAB.20261218.005'},
            },
          });
        }
        if (options.path.endsWith('/weights')) {
          return _json(200, {'success': true, 'data': <String, dynamic>{}});
        }
        return _json(200, {'success': true, 'data': _sample});
      });
      ApiService.instance.httpClientAdapter = server;

      final outcome = await ScanSyncService.drain();

      expect(outcome.synced, 3);
      expect(server.requests.map((r) => r.path.split('/').last), [
        'identity',
        'scan',
        'weights',
      ]);
      final identity = server.requests[0].data as Map;
      expect(identity['labCode'], 'SPR.QLAB.20261218.005');
      expect(
        identity['receivedAt'],
        DateTime(2026, 12, 18, 9).toUtc().toIso8601String(),
      );
      expect(
        (server.requests[1].data as Map)['scanned_at'],
        DateTime(2026, 12, 18, 9, 30).toUtc().toIso8601String(),
      );
      expect(await PendingScanService.getAll(), isEmpty);
      expect(await LabCodeNoticeService.getAll(), isEmpty);
    });

    test('a server that is down stops the send and refuses nothing', () async {
      await queueAll();
      ApiService.instance.httpClientAdapter = _Server(
        (options) async => _json(503, {'success': false, 'error': 'down'}),
      );

      final outcome = await ScanSyncService.drain();

      expect(outcome.stoppedOffline, isTrue);
      expect(outcome.rejected, 0);
      final queue = await PendingScanService.getAll();
      expect(queue, hasLength(3));
      expect(queue.where((item) => item.hasFailed), isEmpty);
    });

    test('a Sample ID the server refuses is marked, and the rest still go',
        () async {
      await queueAll();
      ApiService.instance.httpClientAdapter = _Server((options) async {
        if (options.path.endsWith('/identity')) {
          return _json(409, {
            'success': false,
            'error': 'Sample ID sudah dipakai sampel lain.',
          });
        }
        if (options.path.endsWith('/weights')) {
          return _json(200, {'success': true, 'data': <String, dynamic>{}});
        }
        return _json(200, {'success': true, 'data': _sample});
      });

      final outcome = await ScanSyncService.drain();

      expect(outcome.rejected, 1);
      expect(outcome.synced, 2);
      final left = await PendingScanService.getAll();
      expect(left.single.kind, PendingScan.kindIdentity);
      expect(left.single.failureReason, 'Sample ID sudah dipakai sampel lain.');
    });

    test('a Lab Code the server had to change is told to the preparator',
        () async {
      await PendingScanService.putEdit(
        _edit(
          'i-1',
          PendingScan.kindIdentity,
          payload: {'placeId': 'p1', 'labCode': 'SPR.QLAB.20261218.005'},
        ),
      );
      ApiService.instance.httpClientAdapter = _Server(
        (options) async => _json(200, {
          'success': true,
          'data': {
            'sampleIdent': 'A/1',
            'labRecord': {'id': 'lr-1', 'labCode': 'SPR.QLAB.20261218.007'},
          },
        }),
      );

      await ScanSyncService.drain();

      final notice = (await LabCodeNoticeService.getAll()).single;
      expect(notice.sampleCode, 'SMPL-2026-00001');
      expect(notice.given, 'SPR.QLAB.20261218.005');
      expect(notice.kept, 'SPR.QLAB.20261218.007');
    });
  });
}
