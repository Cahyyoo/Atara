import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:atara/l10n/app_localizations.dart';
import 'package:atara/models/sample_identity.dart';
import 'package:atara/models/sample_model.dart';
import 'package:atara/models/stage_board.dart';
import 'package:atara/models/stage_model.dart';
import 'package:atara/providers/stages_provider.dart';
import 'package:atara/screens/update_status_screen.dart';
import 'package:atara/services/sample_cache_service.dart';

/// A preparator moves a sample up to PREP KERING and no further: ANALISA
/// follows once the analyst saves the results. The server holds the line
/// (STAGE_BEYOND_LIMIT); the app does not offer what would be refused.
const _stages = [
  StageModel(id: 's1', key: 'RECEIVED', name: 'DITERIMA', sequenceOrder: 1),
  StageModel(id: 's2', key: 'WET_PREP', name: 'PREP BASAH', sequenceOrder: 2),
  StageModel(id: 's3', key: 'DRY_PREP', name: 'PREP KERING', sequenceOrder: 3),
  StageModel(id: 's4', key: 'ANALYSIS', name: 'ANALISA', sequenceOrder: 4),
  StageModel(id: 's5', key: 'REPORT', name: 'REPORT', sequenceOrder: 5),
];

SampleModel _sampleAt(StageModel stage) => SampleModel(
  id: 'id-${stage.id}',
  sampleCode: 'SMPL-2026-0${stage.sequenceOrder}000',
  status: SampleStatus.inProgress,
  currentStage: stage,
  createdByName: 'Main Admin',
  updatedAt: DateTime.utc(2026, 12, 9, 3),
  sampleIdent: 'MOL LIM 10/A11/100.1/25',
  hasSampleIdent: true,
);

Future<void> _open(WidgetTester tester, SampleModel sample) async {
  // Tall: the MC section sits above the stage list from PREP BASAH on, and a
  // scrolling viewport does not build what is off screen.
  tester.view.physicalSize = const Size(400 * 3, 2400 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  SharedPreferences.setMockInitialValues({
    'atara_token': 'stored.jwt',
    'atara_user': jsonEncode({
      'id': 'u1',
      'name': 'Siti',
      'email': 'siti@atara.local',
      'role': 'PREPARATOR',
    }),
  });
  await SampleCacheService.save(sample);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [stagesProvider.overrideWith((ref) async => _stages)],
      child: MaterialApp(
        locale: const Locale('en'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: UpdateStatusScreen(sampleCode: sample.sampleCode),
      ),
    ),
  );
  for (var i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 200));
  }
}

void main() {
  setUp(() => HttpOverrides.global = _UnreachableServer());
  tearDown(() => HttpOverrides.global = null);

  test('the stages on offer stop at PREP KERING', () {
    expect(preparatorStageLimit(_stages), 3);
    expect(preparatorStages(_stages).map((stage) => stage.key), [
      'RECEIVED',
      'WET_PREP',
      'DRY_PREP',
    ]);
    // An older server with no keys: nothing is held back, the server decides.
    const unkeyed = [StageModel(id: 'a', name: 'A', sequenceOrder: 1)];
    expect(preparatorStages(unkeyed), unkeyed);
  });

  testWidgets('ANALISA and REPORT are not on the list', (tester) async {
    await _open(tester, _sampleAt(_stages[1]));

    expect(find.text('DRY PREP'), findsWidgets);
    expect(find.text('ANALYSIS'), findsNothing);
    expect(find.text('REPORT'), findsNothing);
  });

  testWidgets('from PREP KERING on it says what moves the sample next', (
    tester,
  ) async {
    await _open(tester, _sampleAt(_stages[2]));
    expect(find.textContaining('ANALISA follows on its own'), findsOneWidget);
  });

  test('a sample in PREP KERING or later is not on the to-do list', () {
    Map<String, dynamic> column(String key, String kind, int count) => {
      'id': key,
      'kind': kind,
      'stageKey': key,
      'stageName': key,
      'count': count,
      'overdue': 0,
      'cards': [],
    };
    final board = StageBoard.fromJson({
      'generatedAt': '2026-12-09T03:00:00.000Z',
      'slaHours': 24,
      'columns': [
        column('RECEIVED', 'stage', 2),
        column('WET_PREP', 'stage', 3),
        column('DRY_PREP', 'stage', 4),
        column('ANALYSIS', 'stage', 5),
        column('REPORT', 'done', 6),
      ],
    });
    expect(board.waiting.map((column) => column.stageKey), [
      'RECEIVED',
      'WET_PREP',
    ]);
  });

  test('a record without a lab code yet still reads as an identity', () {
    final identity = SampleIdentity.tryFromJson({
      'id': 'rec-1',
      'labCode': null,
      'placeId': 'p1',
    });
    expect(identity, isNotNull);
    expect(identity!.labCode, isNull);
    expect(identity.placeId, 'p1');
  });
}

class _UnreachableServer extends HttpOverrides {
  @override
  HttpClient createHttpClient(SecurityContext? context) => _FailingClient();
}

class _FailingClient implements HttpClient {
  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) async {
    throw const SocketException('no route to host in a test');
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
