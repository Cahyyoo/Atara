import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:atara/l10n/app_localizations.dart';
import 'package:atara/models/master_option.dart';
import 'package:atara/models/offline_sample.dart';
import 'package:atara/models/pending_scan.dart';
import 'package:atara/models/sample_identity.dart';
import 'package:atara/models/sample_model.dart';
import 'package:atara/providers/master_options_provider.dart';
import 'package:atara/screens/sample_identity_screen.dart';
import 'package:atara/services/api_exception.dart';
import 'package:atara/services/lab_code.dart';
import 'package:atara/services/offline_pack_service.dart';
import 'package:atara/services/pending_scan_service.dart';
import 'package:atara/theme/app_theme.dart';
import 'package:atara/widgets/ios/inset_section.dart';

/// The identity form, answered without a server: it previews the Sample ID as
/// it is typed, warns when another sample already holds it, and refuses to save
/// until the clash is gone.

const _options = [
  MasterOption(id: 'p1', kind: MasterKind.place, code: 'MOL'),
  MasterOption(id: 'k1', kind: MasterKind.pit, code: 'A4'),
  MasterOption(id: 'n1', kind: MasterKind.nonProd, code: 'BG'),
  MasterOption(id: 'u1', kind: MasterKind.sub, code: '-20', sortOrder: 1),
  MasterOption(id: 'u2', kind: MasterKind.sub, code: 'REP', sortOrder: 2),
  MasterOption(
    id: 'u3',
    kind: MasterKind.sub,
    code: 'OLD',
    sortOrder: 3,
    isActive: false,
  ),
];

SampleModel _sample({
  String? placeId,
  String? ident,
  String? nonProdId,
  String? sequenceNo,
}) => SampleModel(
  id: 's1',
  sampleCode: 'SMPL-2026-00091',
  sampleIdent: ident,
  identity: SampleIdentity(
    labRecordId: 'rec-1',
    labCode: 'SPR.QLAB.20261014.002',
    placeId: placeId,
    nonProdId: nonProdId,
    sequenceNo: sequenceNo,
    pitId: placeId == null ? null : 'k1',
  ),
  status: SampleStatus.pending,
  currentStage: null,
  createdByName: 'Database Staff',
  updatedAt: DateTime.utc(2026, 10, 14),
);

typedef _Call = ({SampleIdentity identity, bool dryRun, List<String> subs});

Future<List<_Call>> _pump(
  WidgetTester tester, {
  required SampleModel sample,
  String? clashWith,
  List<String> subs = const [],
  bool offline = false,
}) async {
  final calls = <_Call>[];
  tester.view.physicalSize = const Size(400 * 3, 2000 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    ProviderScope(
      overrides: [masterOptionsProvider.overrideWith((ref) async => _options)],
      child: MaterialApp(
        locale: const Locale('id'),
        theme: AppTheme.light,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        // Pushed over a page, as it is in the app, so a save has something to
        // pop back to.
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute<bool>(
                builder: (context) => SampleIdentityScreen(
                  sampleCode: sample.sampleCode,
                  fetchIdentity: (_) async => offline
                      ? throw const ApiException(
                          'offline',
                          kind: ApiErrorKind.unreachable,
                        )
                      : IdentitySnapshot(
                          sampleIdent: sample.sampleIdent,
                          identity: sample.identity!,
                          subs: subs,
                        ),
                  submitIdentity:
                      (identity, {required dryRun, required subs}) async {
                    calls.add((identity: identity, dryRun: dryRun, subs: subs));
                    return IdentityCheck(
                      sampleIdent: null,
                      changed: true,
                      clashSampleCode: clashWith,
                      identity: identity,
                    );
                  },
                ),
              ),
            ),
            child: const Text('open'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  return calls;
}

Finder _field(String label) => find.descendant(
  of: find.ancestor(of: find.text(label), matching: find.byType(Row)).first,
  matching: find.byType(EditableText),
);

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    OfflinePackService.resetForTest();
  });

  group('with no signal', () {
    testWidgets('a barcode the phone has never seen is saved to the queue, '
        'with a Lab Code from the phone', (tester) async {
      final calls = await _pump(tester, sample: _sample(), offline: true);

      await tester.tap(find.text('Kode Non-Produksi'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('BG'));
      await tester.pumpAndSettle();
      await tester.enterText(_field('No Sample'), '12');
      await tester.pump(const Duration(milliseconds: 450));
      expect(find.text('BG/12'), findsOneWidget);

      await tester.tap(find.text('Simpan Sample ID'));
      await tester.pumpAndSettle(const Duration(seconds: 3));

      expect(calls, isEmpty, reason: 'the server is never asked');
      expect(find.text('open'), findsOneWidget, reason: 'saved and closed');
      final queued = (await PendingScanService.getAll()).single;
      expect(queued.kind, PendingScan.kindIdentity);
      expect(queued.sampleCode, 'SMPL-2026-00091');
      expect(queued.payload?['nonProdId'], 'n1');
      final day = shiftDayOf(queued.queuedAt);
      expect(queued.payload?['labCode'], formatLabCode(day, 1));

      // The phone's copy has it at once: found by its Lab Code, with its id.
      final packed = await OfflinePackService.find('SMPL-2026-00091');
      expect(packed?.sampleIdent, 'BG/12');
      expect(
        await OfflinePackService.sampleCodeForLabCode(formatLabCode(day, 1)),
        'SMPL-2026-00091',
      );
    });

    testWidgets('a Sample ID another sample on the phone holds is a clash', (
      tester,
    ) async {
      await OfflinePackService.put(
        OfflineSample.blank('SMPL-2026-00050').withIdentity(
          const SampleIdentity(labRecordId: 'r', nonProdId: 'n1'),
          sampleIdent: 'BG/12',
          labCode: 'SPR.QLAB.20261218.003',
        ),
      );
      await _pump(tester, sample: _sample(), offline: true);

      await tester.tap(find.text('Kode Non-Produksi'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('BG'));
      await tester.pumpAndSettle();
      await tester.enterText(_field('No Sample'), '12');
      await tester.pump(const Duration(milliseconds: 450));

      expect(find.textContaining('SMPL-2026-00050'), findsWidgets);
      expect(await PendingScanService.getAll(), isEmpty);
    });
  });

  testWidgets('previews the Sample ID from the parts already on the record', (
    tester,
  ) async {
    await _pump(
      tester,
      sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
    );

    expect(find.text('SPR.QLAB.20261014.002'), findsOneWidget);
    expect(find.text('MOL/A4'), findsOneWidget);
    expect(find.text('Belum ada yang diubah.'), findsOneWidget);
  });

  testWidgets('asks for one of the five before there is anything to preview', (
    tester,
  ) async {
    await _pump(tester, sample: _sample());

    expect(find.text('Isi minimal satu: Tempat, Ore Class, Kode Non-Produksi, Sir, atau Lokasi Pit.'), findsOneWidget);
  });

  testWidgets('checks a change with the server, then saves it', (tester) async {
    final calls = await _pump(
      tester,
      sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
    );

    await tester.enterText(_field('No Sample'), '919');
    await tester.pump();
    expect(find.text('MOL/A4/919'), findsOneWidget);

    await tester.pump(const Duration(milliseconds: 450));
    expect(calls.single.dryRun, isTrue);
    expect(calls.single.identity.sequenceNo, '919');

    await tester.tap(find.text('Simpan Sample ID'));
    await tester.pump();
    expect(calls.last.dryRun, isFalse);
    expect(calls.last.identity.placeId, 'p1');
    // Saved: back on the page it was opened from, with the toast gone.
    await tester.pumpAndSettle(const Duration(seconds: 3));
    expect(find.text('open'), findsOneWidget);
  });

  testWidgets('composes an id without a place, with a sample number in text', (
    tester,
  ) async {
    final calls = await _pump(tester, sample: _sample());

    await tester.tap(find.text('Kode Non-Produksi'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('BG'));
    await tester.pumpAndSettle();
    await tester.enterText(_field('No Sample'), 'a12');
    await tester.pump();
    expect(find.text('BG/A12'), findsOneWidget);

    await tester.pump(const Duration(milliseconds: 450));
    await tester.tap(find.text('Simpan Sample ID'));
    await tester.pump();
    expect(calls.last.dryRun, isFalse);
    expect(calls.last.identity.placeId, isNull);
    expect(calls.last.identity.sequenceNo, 'a12');
    await tester.pumpAndSettle(const Duration(seconds: 3));
  });

  testWidgets('saves a sample that has the parts of an id but none yet', (
    tester,
  ) async {
    final calls = await _pump(
      tester,
      sample: _sample(nonProdId: 'n1', sequenceNo: '919'),
    );
    expect(find.text('BG/919'), findsOneWidget);
    expect(find.text('Belum ada yang diubah.'), findsNothing);

    await tester.tap(find.text('Simpan Sample ID'));
    await tester.pump();
    expect(calls.single.dryRun, isFalse);
    await tester.pumpAndSettle(const Duration(seconds: 3));
  });

  testWidgets('names the sample already holding the id and will not save', (
    tester,
  ) async {
    final calls = await _pump(
      tester,
      sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
      clashWith: 'SMPL-2026-00001',
    );

    await tester.enterText(_field('No Sample'), '7');
    await tester.pump(const Duration(milliseconds: 450));

    expect(
      find.text('Sample ID ini sudah dipakai oleh SMPL-2026-00001.'),
      findsOneWidget,
    );
    await tester.tap(find.text('Simpan Sample ID'));
    await tester.pump();
    expect(calls.where((call) => !call.dryRun), isEmpty);
  });

  testWidgets('refuses a number out of range before asking anyone', (
    tester,
  ) async {
    final calls = await _pump(
      tester,
      sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
    );

    await tester.enterText(_field('Jumlah Karung'), '123456');
    await tester.pump(const Duration(milliseconds: 450));

    expect(find.text('Isi bilangan bulat 0–99999.'), findsOneWidget);
    expect(calls, isEmpty);
  });

  group('the MC box', () {
    Finder mcIcon(IconData icon) => find.descendant(
      of: find.ancestor(of: find.text('MC'), matching: find.byType(InsetRow)),
      matching: find.byIcon(icon),
    );

    testWidgets('is ticked to begin with, and unticking it is a change', (
      tester,
    ) async {
      final calls = await _pump(
        tester,
        sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
      );
      expect(find.text('Timbang kadar air sampel ini'), findsOneWidget);
      expect(mcIcon(CupertinoIcons.checkmark_square_fill), findsOneWidget);
      expect(find.text('Belum ada yang diubah.'), findsOneWidget);

      await tester.tap(find.text('MC'));
      await tester.pump();
      expect(mcIcon(CupertinoIcons.square), findsOneWidget);
      expect(find.text('Belum ada yang diubah.'), findsNothing);
      // Checked with the server first, like any other change.
      await tester.pump(const Duration(milliseconds: 450));
      expect(calls.single.dryRun, isTrue);
      expect(calls.single.identity.needsMc, isFalse);

      await tester.tap(find.text('Simpan Sample ID'));
      await tester.pump();
      expect(calls.last.dryRun, isFalse);
      expect(calls.last.identity.needsMc, isFalse);
      await tester.pumpAndSettle(const Duration(seconds: 3));
    });

    testWidgets('a second tap ticks it again, leaving nothing to save', (
      tester,
    ) async {
      await _pump(tester, sample: _sample(placeId: 'p1', ident: 'MOL/A4'));
      await tester.tap(find.text('MC'));
      await tester.pump();
      await tester.tap(find.text('MC'));
      await tester.pump(const Duration(milliseconds: 450));
      expect(mcIcon(CupertinoIcons.checkmark_square_fill), findsOneWidget);
      expect(find.text('Belum ada yang diubah.'), findsOneWidget);
    });
  });

  group('sub-samples', () {
    // The Sub Control box alone: the MC box beside it has the same icons.
    Finder subControlIcon(IconData icon) => find.descendant(
      of: find.ancestor(
        of: find.text('Sub Control'),
        matching: find.byType(InsetRow),
      ),
      matching: find.byIcon(icon),
    );
    final ticked = subControlIcon(CupertinoIcons.checkmark_square_fill);
    final unticked = subControlIcon(CupertinoIcons.square);

    /// Types [code] into the dialog behind "Tambah sub sampel lain".
    Future<void> addOwn(WidgetTester tester, String code) async {
      await tester.tap(find.text('Tambah sub sampel lain'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(CupertinoTextField).last, code);
      await tester.tap(find.text('Tambah'));
      await tester.pumpAndSettle();
    }

    testWidgets('Sub Control makes every one on the list', (tester) async {
      final calls = await _pump(
        tester,
        sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
      );
      // One box for them all; a retired code is not among them.
      expect(find.text('-20, REP'), findsOneWidget);
      expect(unticked, findsOneWidget);

      await tester.tap(find.text('Sub Control'));
      await tester.pump();
      expect(ticked, findsOneWidget);
      expect(find.text('Belum ada yang diubah.'), findsNothing);

      await tester.tap(find.text('Simpan Sample ID'));
      await tester.pump();
      expect(calls.single.dryRun, isFalse);
      expect(calls.single.subs, ['-20', 'REP']);
      await tester.pumpAndSettle(const Duration(seconds: 3));
    });

    testWidgets('a second tap unticks Sub Control again', (tester) async {
      final calls = await _pump(
        tester,
        sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
      );
      await tester.tap(find.text('Sub Control'));
      await tester.pump();
      await tester.tap(find.text('Sub Control'));
      await tester.pump();

      expect(unticked, findsOneWidget);
      expect(find.text('Belum ada yang diubah.'), findsOneWidget);
      await tester.tap(find.text('Simpan Sample ID'));
      await tester.pump();
      expect(calls, isEmpty);
    });

    testWidgets('makes only those missing, and names those already there', (
      tester,
    ) async {
      final calls = await _pump(
        tester,
        sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
        // One on the list, and one typed for this sample alone.
        subs: ['-20', 'X9'],
      );
      expect(find.text('Sudah ada'), findsOneWidget);
      expect(find.text('-20, X9'), findsOneWidget);

      await tester.tap(find.text('Sub Control'));
      await tester.pump();
      await tester.tap(find.text('Simpan Sample ID'));
      await tester.pump();
      expect(calls.single.subs, ['REP']);
      await tester.pumpAndSettle(const Duration(seconds: 3));
    });

    testWidgets('Sub Control stays ticked once they are all there', (
      tester,
    ) async {
      await _pump(
        tester,
        sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
        subs: ['-20', 'REP'],
      );
      expect(ticked, findsOneWidget);
      await tester.tap(find.text('Sub Control'));
      await tester.pump();
      expect(ticked, findsOneWidget);
      expect(find.text('Belum ada yang diubah.'), findsOneWidget);
    });

    testWidgets('adds another for this sample alone, and takes it back', (
      tester,
    ) async {
      final calls = await _pump(
        tester,
        sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
      );
      // Written as the server writes one, its brackets left out.
      await addOwn(tester, ' (kasar  2) ');
      await addOwn(tester, 'KASAR 2');
      await addOwn(tester, 'halus');
      expect(find.text('KASAR 2'), findsOneWidget);

      await tester.tap(find.byIcon(CupertinoIcons.xmark_circle_fill).last);
      await tester.pump();
      expect(find.text('HALUS'), findsNothing);

      await tester.tap(find.text('Simpan Sample ID'));
      await tester.pump();
      expect(calls.single.subs, ['KASAR 2']);
      await tester.pumpAndSettle(const Duration(seconds: 3));
    });

    testWidgets('a BG sample has no Sub Control, only others of its own', (
      tester,
    ) async {
      final calls = await _pump(
        tester,
        sample: _sample(placeId: 'p1', ident: 'MOL BG/A4', nonProdId: 'n1'),
      );
      expect(find.text('Sub Control'), findsNothing);
      expect(find.textContaining('9 sub sampel'), findsNothing);

      await addOwn(tester, 'x1');
      await tester.tap(find.text('Simpan Sample ID'));
      await tester.pump();
      expect(calls.single.subs, ['X1']);
      await tester.pumpAndSettle(const Duration(seconds: 3));
    });

    testWidgets('drops the tick when the sample turns out to be BG', (
      tester,
    ) async {
      final calls = await _pump(
        tester,
        sample: _sample(placeId: 'p1', ident: 'MOL/A4'),
      );
      await tester.tap(find.text('Sub Control'));
      await tester.pump();
      await tester.tap(find.text('Kode Non-Produksi'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('BG'));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(milliseconds: 450));
      await tester.tap(find.text('Simpan Sample ID'));
      await tester.pump();
      expect(calls.last.dryRun, isFalse);
      expect(calls.last.subs, isEmpty);
      await tester.pumpAndSettle(const Duration(seconds: 3));
    });
  });

  test('reads a sample number sent as a number or as text', () {
    String? read(Object? value) =>
        SampleIdentity.tryFromJson({'id': 'r', 'sequenceNo': value})!.sequenceNo;
    expect(read(919), '919');
    expect(read('A12'), 'A12');
    expect(read(null), isNull);
  });

  test('reads the sub-samples off the reply, and none from an old server', () {
    const record = {'id': 'rec-1'};
    expect(
      IdentitySnapshot.tryFromJson({'labRecord': record, 'subs': ['-20']})!.subs,
      ['-20'],
    );
    expect(IdentitySnapshot.tryFromJson({'labRecord': record})!.subs, isEmpty);
  });
}
