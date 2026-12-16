import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:atara/l10n/app_localizations.dart';
import 'package:atara/models/moisture_weights.dart';
import 'package:atara/screens/moisture_screen.dart';
import 'package:atara/theme/app_theme.dart';

/// The MC weighing on the phone: Wp and W0, the dry weighings W17, W19, ...
/// settled into Wd, and MC worked out, then saved.
void main() {
  /// The screen opened over a launcher, so its `pop` has somewhere to go.
  /// Returns what it popped with, and what it asked to save.
  Future<({List<bool?> results, List<Map<String, double?>> saved})> pump(
    WidgetTester tester,
    MoistureWeights stored,
  ) async {
    tester.view.physicalSize = const Size(400 * 3, 2400 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);

    final results = <bool?>[];
    final saved = <Map<String, double?>>[];
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('id'),
        theme: AppTheme.light,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: TextButton(
                onPressed: () async {
                  results.add(
                    await Navigator.of(context).push<bool>(
                      CupertinoPageRoute(
                        builder: (context) => MoistureScreen(
                          sampleCode: 'SMPL-2026-00001',
                          fetchWeights: (code) async => stored,
                          saveWeights: ({wp, w0, wd}) async {
                            saved.add({'wp': wp, 'w0': w0, 'wd': wd});
                            return MoistureWeights(wp: wp, w0: w0, wd: wd);
                          },
                        ),
                      ),
                    ),
                  );
                },
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    return (results: results, saved: saved);
  }

  /// The box on the row labelled [label].
  Finder box(String label) => find.descendant(
    of: find.ancestor(of: find.text(label), matching: find.byType(Row)).first,
    matching: find.byType(CupertinoTextField),
  );

  testWidgets('asks for W21 while W19 is more than 5 g from W17, then settles Wd and saves', (
    tester,
  ) async {
    final run = await pump(
      tester,
      const MoistureWeights(wp: 564.5, w0: 3131.5, wd: null),
    );
    expect(find.text('W17'), findsOneWidget);
    expect(find.text('W19'), findsOneWidget);
    expect(find.text('W21'), findsNothing);

    await tester.enterText(box('W17'), '2300');
    await tester.enterText(box('W19'), '2290');
    await tester.pump();
    expect(find.text('W21'), findsOneWidget);
    expect(
      find.text('Selisih W19 − W17: 10.00 g, lebih dari 5 g. Timbang W21.'),
      findsOneWidget,
    );

    await tester.enterText(box('W21'), '2286,0');
    await tester.pump();
    expect(find.text('Selisih W21 − W19: 4.00 g. Wd = W21.'), findsOneWidget);
    expect(find.text('2286'), findsOneWidget, reason: 'Wd');
    // (3131.5 - 2286) * 100 / (3131.5 - 564.5)
    expect(find.text('32.94'), findsOneWidget);

    await tester.tap(find.text('Simpan MC'));
    await tester.pumpAndSettle();
    expect(run.saved, [
      {'wp': 564.5, 'w0': 3131.5, 'wd': 2286},
    ]);
    expect(run.results, [true]);
    // Let the "saved" toast run out.
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
  });

  testWidgets('keeps the stored Wd until new dry weighings settle', (
    tester,
  ) async {
    await pump(
      tester,
      const MoistureWeights(wp: 564.5, w0: 3131.5, wd: 2276),
    );
    expect(find.text('33.33'), findsOneWidget);
    expect(
      find.text(
        'Wd yang tersimpan tetap dipakai sampai penimbangan kering baru selesai.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('says so, and will not save, when Wd is heavier than W0', (
    tester,
  ) async {
    final run = await pump(
      tester,
      const MoistureWeights(wp: 564.5, w0: 2000, wd: null),
    );
    await tester.enterText(box('W17'), '2300');
    await tester.enterText(box('W19'), '2299');
    await tester.pump();
    expect(find.text('Wd harus di antara Wp dan W0.'), findsOneWidget);

    await tester.tap(find.text('Simpan MC'));
    await tester.pumpAndSettle();
    expect(run.saved, isEmpty);
  });

  testWidgets('is read only in FINAL REPORT', (tester) async {
    await pump(
      tester,
      const MoistureWeights(wp: 564.5, w0: 3131.5, wd: 2276, locked: true),
    );
    expect(
      find.text('Sampel ini di FINAL REPORT; penimbangannya terkunci.'),
      findsOneWidget,
    );
    expect(find.text('Simpan MC'), findsNothing);
    final wp = tester.widget<CupertinoTextField>(box('Wp (cawan)'));
    expect(wp.readOnly, isTrue);
  });
}
