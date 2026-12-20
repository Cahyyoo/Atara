import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:atara/l10n/app_localizations.dart';
import 'package:atara/models/sample_identity.dart';
import 'package:atara/models/sample_model.dart';
import 'package:atara/models/stage_model.dart';
import 'package:atara/providers/my_work_provider.dart';
import 'package:atara/providers/stages_provider.dart';
import 'package:atara/providers/todo_provider.dart';
import 'package:atara/screens/update_status_screen.dart';
import 'package:atara/services/api_exception.dart';
import 'package:atara/services/sample_cache_service.dart';
import 'package:atara/theme/app_theme.dart';
import 'package:atara/widgets/ios/inset_section.dart';
import 'package:atara/widgets/ios/ios_button.dart';
import 'package:atara/widgets/sample_history.dart';
import 'package:atara/widgets/status_view.dart';

import 'support/sample_fixtures.dart';

/// The one sample page — "Detail Sampel" — built in every state it can be in.
///
/// It replaced a read-only detail page whose tests these were. That page had
/// once gone without a widget test at all: the screen a preparator reaches by
/// tapping any recorded row, and nothing ever built it. That is the same gap documented at the top of
/// scan_history_screen_test.dart, which is how an ErrorWidget once shipped on
/// the history screen — and a user then reported a brief red box with text at
/// the top of THIS screen, which is Flutter's RenderErrorBox in a debug build.
///
/// Every test here asserts two things rather than one. `takeException()` catches
/// the throw itself, and `find.byType(ErrorWidget) findsNothing` catches the case
/// where the throw happened on an earlier frame and Flutter has already healed
/// the tree with a red box — which takeException alone sails past.
///
/// The seam is the cache, not the network. `initState` calls
/// `_showCachedWhileFetching`, which reads `SampleCacheService.load`, which is
/// only SharedPreferences. Seeding it renders the entire loaded page — summary
/// card, history section, action button — with no server and no injection point
/// added to production code.
Future<void> pumpDetail(
  WidgetTester tester, {
  SampleModel? cached,
  SampleModel? served,
  Object? failWith,
  bool hold = false,
  ThemeData? theme,
  Locale locale = const Locale('id'),
  String sampleCode = 'SMPL-2026-00001',
  List<StageModel> stages = const [
    StageModel(id: 'stage-1', name: 'Received', sequenceOrder: 1),
    StageModel(id: 'stage-2', name: 'Drying', sequenceOrder: 2),
    StageModel(id: 'stage-3', name: 'Analysis', sequenceOrder: 3),
  ],
}) async {
  SharedPreferences.setMockInitialValues({});
  if (cached != null) await SampleCacheService.save(cached);

  await tester.pumpWidget(
    ProviderScope(
      // A fixed workflow: the stage list is a second request, and this page
      // asks for it too.
      overrides: [stagesProvider.overrideWith((ref) async => stages)],
      child: MaterialApp(
        locale: locale,
        theme: theme ?? AppTheme.light,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Builder(
          // The skeleton's pulse repeats for ever, so pumpAndSettle would hang
          // here — the same reason the history screen's harness does this.
          builder: (context) => MediaQuery(
            data: MediaQuery.of(context).copyWith(disableAnimations: true),
            child: UpdateStatusScreen(
              sampleCode: sampleCode,
              // `hold` parks the screen in its loading branch for good. A real
              // request cannot be used here at all: dio leaves a pending timer
              // that fails the binding at teardown, and waiting its timeout out
              // would land the screen in the error branch, which replaces
              // whatever the cache had already put on screen.
              fetchSample: (code) {
                if (hold) return Completer<SampleModel>().future;
                if (failWith != null) return Future.error(failWith);
                return Future.value(served ?? cached ?? sampleFixture());
              },
              // A stand-in for the identity form, which would make a request
              // of its own the moment it opened.
              identityPage: (code) =>
                  const Scaffold(body: Center(child: Text('identity form'))),
              moisturePage: (code) =>
                  const Scaffold(body: Center(child: Text('moisture form'))),
            ),
          ),
        ),
      ),
    ),
  );
  // Two pumps: the first paints the loading branch, the second lets the cache
  // read and the fetch land so the loaded branch builds.
  await tester.pump();
  await tester.pump();
}

/// What every test here asserts, and why it is two assertions.
void expectNoRenderError(WidgetTester tester, {required String reason}) {
  expect(tester.takeException(), isNull, reason: reason);
  expect(
    find.byType(ErrorWidget),
    findsNothing,
    reason:
        'a throw on an earlier frame leaves a healed red box behind, which '
        'takeException does not see',
  );
}

void main() {
  tearDown(SharedPreferences.resetStatic);

  testWidgets('builds its loading state without throwing', (tester) async {
    // No cache and a request that never answers: the loading branch, parked.
    await pumpDetail(tester, hold: true);

    expectNoRenderError(tester, reason: 'the first frame must build clean');
  });

  testWidgets('builds a full page from the cache without throwing', (
    tester,
  ) async {
    await pumpDetail(tester, cached: sampleFixture());

    expectNoRenderError(tester, reason: 'the loaded branch must build clean');
    expect(find.text('SMPL-2026-00001'), findsWidgets);
  });

  testWidgets('shows the stored-on-the-phone notice for a cached sample', (
    tester,
  ) async {
    // SampleCacheService.load returns asCached(), so isFromCache is set and the
    // dense ToneBanner renders at the top of the body.
    //
    // The fetch is parked, and it has to be: the server's answer is
    // authoritative and is NOT from the cache, so letting it land correctly
    // clears the banner. That is the screen behaving properly, not a bug —
    // which the first version of this test mistook it for.
    await pumpDetail(tester, cached: sampleFixture(), hold: true);

    expectNoRenderError(tester, reason: 'the cached banner must build clean');
    expect(find.byType(ToneBanner), findsOneWidget);
  });

  testWidgets('builds a sample with no history without throwing', (
    tester,
  ) async {
    // The other sliver in that slot: a SliverToBoxAdapter rather than an
    // InsetSectionSliver. A box in a sliver slot is exactly the mistake that
    // produced the last red slab, so both branches get pumped.
    await pumpDetail(tester, cached: sampleFixture(logs: 0));

    expectNoRenderError(tester, reason: 'the empty-history branch');
    expect(find.byType(InsetSectionSliver), findsNothing);
  });

  testWidgets('builds a long history without throwing', (tester) async {
    // Thirty rows of history, of which the page shows the latest three and a
    // way to the rest: the stage to record must not drop below the fold.
    tester.view.physicalSize = const Size(400 * 3, 2400 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);

    await pumpDetail(tester, cached: sampleFixture(logs: 30));

    expectNoRenderError(tester, reason: 'thirty history rows');
    expect(find.text('Lihat semua (30)'), findsOneWidget);
  });

  testWidgets('builds a sample with no current stage and no ident', (
    tester,
  ) async {
    // Both nullable fields at once: a barcode printed before anyone knew what
    // it was for.
    await pumpDetail(
      tester,
      cached: sampleFixture(
        sampleIdent: null,
        withStage: false,
        status: SampleStatus.pending,
      ),
    );

    expectNoRenderError(tester, reason: 'nulls must not reach a ! or a cast');
  });

  testWidgets('builds in dark mode without throwing', (tester) async {
    // The dark palette carries different values, and a null tone reaching a
    // decoration would only show up in one of the two.
    await pumpDetail(tester, cached: sampleFixture(), theme: AppTheme.dark);

    expectNoRenderError(tester, reason: 'dark palette');
  });

  testWidgets('reads in English too', (tester) async {
    await pumpDetail(
      tester,
      cached: sampleFixture(),
      locale: const Locale('en'),
    );

    expectNoRenderError(tester, reason: 'the English ARB');
  });

  testWidgets('builds its error state without throwing', (tester) async {
    // A refusal from the server, not a missing one: with no signal, or the
    // server down (5xx), the page carries on so a stage can still be queued,
    // and only a real answer from the server is an error.
    await pumpDetail(
      tester,
      failWith: const ApiException(
        'boom',
        statusCode: 400,
        kind: ApiErrorKind.server,
      ),
    );

    expectNoRenderError(
      tester,
      reason:
          'the error branch keeps the same '
          'AppPage bar as every other state',
    );
    expect(find.text('Coba Lagi'), findsOneWidget);
  });

  testWidgets('builds its not-found state without throwing', (tester) async {
    await pumpDetail(
      tester,
      failWith: const ApiException(
        'missing',
        statusCode: 404,
        kind: ApiErrorKind.server,
      ),
    );

    expectNoRenderError(tester, reason: 'the notFound branch');
  });

  testWidgets('an unexpected error is still a page, not a crash', (
    tester,
  ) async {
    // The bare `catch` at the end of _fetch. A TypeError out of model parsing
    // lands here, and it must read as a page rather than a red slab.
    await pumpDetail(tester, failWith: StateError('parsing went wrong'));

    expectNoRenderError(tester, reason: 'the catch-all branch');
  });

  testWidgets('no signal keeps a good cached page on screen', (tester) async {
    // The cache puts a full page up, then the request fails because the server
    // cannot be reached. Nothing was decided, so the cached page stays — with
    // its notice — and a stage can still be recorded and queued.
    await pumpDetail(
      tester,
      cached: sampleFixture(),
      failWith: const ApiException('offline', kind: ApiErrorKind.unreachable),
    );

    expectNoRenderError(tester, reason: 'still no render error either way');
    expect(find.text('Coba Lagi'), findsNothing);
    expect(find.text('SMPL-2026-00001'), findsWidgets);
  });

  group('a sample with no Sample ID', () {
    // Tall enough that the banner and the save button, at the foot of a lazily
    // built list, are on screen and so built at all.
    Future<void> tall(WidgetTester tester) async {
      tester.view.physicalSize = const Size(400 * 3, 2400 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
    }

    testWidgets('opens the identity form as soon as the server says so', (
      tester,
    ) async {
      await tall(tester);
      await pumpDetail(tester, served: sampleFixture(sampleIdent: null));
      await tester.pumpAndSettle();

      expectNoRenderError(tester, reason: 'the form is pushed over the page');
      expect(find.text('identity form'), findsOneWidget);
    });

    testWidgets('keeps the stage locked after the form is backed out of', (
      tester,
    ) async {
      await tall(tester);
      await pumpDetail(tester, served: sampleFixture(sampleIdent: null));
      await tester.pumpAndSettle();
      tester.state<NavigatorState>(find.byType(Navigator).first).pop();
      await tester.pumpAndSettle();

      expect(find.text('identity form'), findsNothing, reason: 'once only');
      expect(
        find.text('Isi Sample ID dulu sebelum memperbarui tahap.'),
        findsOneWidget,
      );
      final save = tester.widget<AppButton>(
        find.widgetWithText(AppButton, 'Simpan & Perbarui Tahap'),
      );
      expect(save.onPressed, isNull);
    });

    testWidgets('opens the identity form from the cache too, with no signal', (
      tester,
    ) async {
      // With no signal the look-up answers with the phone's copy
      // (ApiService.offlineSample), and the form saves to the queue, so that
      // copy is reason enough to raise it.
      await tall(tester);
      await pumpDetail(
        tester,
        served: sampleFixture(sampleIdent: null).asCached(),
      );
      await tester.pumpAndSettle();

      expect(find.text('identity form'), findsOneWidget);
    });

    testWidgets('leaves a hidden one alone: having it is what counts', (
      tester,
    ) async {
      await tall(tester);
      await pumpDetail(
        tester,
        served: SampleModel(
          id: 'sample-1',
          sampleCode: 'SMPL-2026-00001',
          hasSampleIdent: true,
          identHidden: true,
          status: SampleStatus.inProgress,
          currentStage: null,
          createdByName: 'Admin',
          updatedAt: DateTime.utc(2026, 10, 16),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('identity form'), findsNothing);
      expect(
        find.text('Isi Sample ID dulu sebelum memperbarui tahap.'),
        findsNothing,
      );
    });

    testWidgets('leaves a sample that has one alone', (tester) async {
      await tall(tester);
      await pumpDetail(tester, served: sampleFixture());
      await tester.pumpAndSettle();

      expect(find.text('identity form'), findsNothing);
      expect(
        find.text('Isi Sample ID dulu sebelum memperbarui tahap.'),
        findsNothing,
      );
    });
  });

  group('the MC section', () {
    const keyed = [
      StageModel(id: 'stage-r', key: 'RECEIVED', name: 'DITERIMA', sequenceOrder: 1),
      StageModel(id: 'stage-wet', key: 'WET_PREP', name: 'PREP BASAH', sequenceOrder: 2),
      StageModel(id: 'stage-dry', key: 'DRY_PREP', name: 'PREP KERING', sequenceOrder: 3),
    ];
    Future<void> tall(WidgetTester tester) async {
      tester.view.physicalSize = const Size(400 * 3, 2400 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
    }

    testWidgets('sits under the history once the sample is in PREP BASAH', (
      tester,
    ) async {
      await tall(tester);
      await pumpDetail(tester, served: sampleFixture(), stages: keyed);
      await tester.pumpAndSettle();

      expectNoRenderError(tester, reason: 'the section is one more card');
      final history = tester.getBottomLeft(find.byType(SampleHistorySection));
      final mc = tester.getTopLeft(find.text('Kadar air (MC)'));
      expect(mc.dy, greaterThan(history.dy), reason: 'below the history');

      await tester.tap(find.text('Kadar air (MC)'));
      await tester.pumpAndSettle();
      expect(find.text('moisture form'), findsOneWidget);
    });

    testWidgets('is not there before PREP BASAH', (tester) async {
      await tall(tester);
      await pumpDetail(
        tester,
        served: sampleFixture(withStage: false),
        stages: keyed,
      );
      await tester.pumpAndSettle();

      expect(find.text('Kadar air (MC)'), findsNothing);
    });

    testWidgets('is not there when the MC box was unticked', (tester) async {
      // Wide: the identity card's rows need the room in the test font.
      tester.view.physicalSize = const Size(900 * 3, 2400 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      final served = sampleFixture();
      await pumpDetail(
        tester,
        served: SampleModel(
          id: served.id,
          sampleCode: served.sampleCode,
          sampleIdent: served.sampleIdent,
          identity: const SampleIdentity(labRecordId: 'rec-1', needsMc: false),
          status: served.status,
          currentStage: served.currentStage,
          createdByName: served.createdByName,
          updatedAt: served.updatedAt,
          logs: served.logs,
        ),
        stages: keyed,
      );
      await tester.pumpAndSettle();

      expect(find.text('Kadar air (MC)'), findsNothing);
    });

    testWidgets('is offered from a cached copy too, with no signal', (
      tester,
    ) async {
      // With no signal the weights are saved to the queue.
      await tall(tester);
      await pumpDetail(
        tester,
        cached: sampleFixture(),
        stages: keyed,
        failWith: const ApiException('offline', kind: ApiErrorKind.unreachable),
      );
      await tester.pumpAndSettle();

      expect(find.text('Kadar air (MC)'), findsOneWidget);
    });
  });

  group('a sample received as its identity is saved', () {
    /// The sample page opened over a launcher, so its `pop` has somewhere to
    /// go, with an identity form that saves at a tap. The sample is [before]
    /// until the form has saved and [after] from then on. The results the
    /// page popped with are returned.
    Future<List<bool?>> pumpLaunched(
      WidgetTester tester, {
      required SampleModel before,
      required SampleModel after,
    }) async {
      tester.view.physicalSize = const Size(400 * 3, 2400 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      SharedPreferences.setMockInitialValues({});

      final results = <bool?>[];
      var saved = false;
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            stagesProvider.overrideWith(
              (ref) async => const [
                StageModel(id: 'stage-1', name: 'Received', sequenceOrder: 1),
                StageModel(id: 'stage-wet', name: 'PREP BASAH', sequenceOrder: 2),
              ],
            ),
            myWorkProvider.overrideWith((ref) => _QuietWork()),
            todoProvider.overrideWith((ref) => _QuietTodo()),
          ],
          child: MaterialApp(
            locale: const Locale('id'),
            theme: AppTheme.light,
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context).copyWith(disableAnimations: true),
              child: child!,
            ),
            home: Builder(
              builder: (context) => Scaffold(
                body: Center(
                  child: TextButton(
                    onPressed: () async {
                      final result = await Navigator.of(context).push<bool>(
                        MaterialPageRoute(
                          builder: (context) => UpdateStatusScreen(
                            sampleCode: 'SMPL-2026-00001',
                            fetchSample: (code) async => saved ? after : before,
                            identityPage: (code) => Builder(
                              builder: (context) => Scaffold(
                                body: Center(
                                  child: TextButton(
                                    onPressed: () {
                                      saved = true;
                                      Navigator.of(context).pop(true);
                                    },
                                    child: const Text('save identity'),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      );
                      results.add(result);
                    },
                    child: const Text('open'),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('save identity'));
      // Frame by frame rather than settled: settling runs the clock on past
      // the success page's hold, and the page is gone before it is looked at.
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      return results;
    }

    testWidgets('ends the visit as a recorded stage, on the stage it reached', (
      tester,
    ) async {
      final results = await pumpLaunched(
        tester,
        before: sampleFixture(sampleIdent: null, withStage: false),
        after: sampleFixture(),
      );

      expectNoRenderError(tester, reason: 'the success page replaces the form');
      expect(find.text('Berhasil Diperbarui'), findsOneWidget);
      expect(find.text('Tahap "PREP BASAH" telah disimpan.'), findsOneWidget);

      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();
      expect(results, [true], reason: 'the scanner counts it as done');
      expect(find.text('open'), findsOneWidget);
    });

    testWidgets('stays when the sample already had a stage', (tester) async {
      final results = await pumpLaunched(
        tester,
        before: sampleFixture(sampleIdent: null),
        after: sampleFixture(),
      );
      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();

      expectNoRenderError(tester, reason: 'the page is fetched again in place');
      expect(find.text('Berhasil Diperbarui'), findsNothing);
      expect(find.text('Simpan & Perbarui Tahap'), findsOneWidget);
      expect(results, isEmpty);
    });
  });
}

/// Home's two tallies, kept off the network: the page refreshes them on a save.
class _QuietWork extends MyWorkNotifier {
  @override
  Future<void> refresh() async {}
}

class _QuietTodo extends TodoNotifier {
  @override
  Future<void> refresh() async {}
}
