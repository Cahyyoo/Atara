import 'package:flutter_test/flutter_test.dart';

import 'package:atara/models/stage_model.dart';
import 'package:atara/services/moisture.dart';

/// The TABEL MC rule: W17 and W19 compared, and the next weighing asked for
/// while two in a row are more than 5 g apart; the first within 5 g is Wd.
void main() {
  group('settleDryWeight', () {
    test('settles on W19 when it is within 5 g of W17', () {
      final settled = settleDryWeight([2300, 2296]);
      expect(settled.fields, 2);
      expect(settled.wd, 2296);
      expect(settled.settledAt, 1);
    });

    test('asks for W21 while W19 is more than 5 g from W17, then settles on it', () {
      expect(settleDryWeight([2300, 2290]).fields, 3);
      expect(settleDryWeight([2300, 2290]).wd, isNull);

      final settled = settleDryWeight([2300, 2290, 2286]);
      expect(settled.fields, 3);
      expect(settled.wd, 2286);
      expect(settled.settledAt, 2);
    });

    test('keeps asking, W23 and on, compared each time with the one before', () {
      final settled = settleDryWeight([2300, 2290, 2280, 2278]);
      expect(settled.fields, 4);
      expect(settled.wd, 2278);
      expect(dryWeighingLabel(settled.settledAt!), 'W23');
    });

    test('takes exactly 5 g, and not a hundredth more', () {
      expect(settleDryWeight([2300, 2295]).wd, 2295);
      expect(settleDryWeight([2300.5, 2295.5]).wd, 2295.5);
      expect(settleDryWeight([2300, 2294.99]).wd, isNull);
    });

    test('waits on a weighing not filled in yet', () {
      expect(settleDryWeight([]).fields, 2);
      expect(settleDryWeight([2300, null]).wd, isNull);
      expect(settleDryWeight([2300, 2290, null]).fields, 3);
    });

    test('drops the later boxes when an earlier weighing is corrected', () {
      final settled = settleDryWeight([2300, 2297, 2000]);
      expect(settled.fields, 2);
      expect(settled.wd, 2297);
    });
  });

  test('names the dry weighings two hours apart from W17', () {
    expect([0, 1, 2, 3].map(dryWeighingLabel), ['W17', 'W19', 'W21', 'W23']);
  });

  test("works MC out as the lab's sheet does", () {
    // Row 10 of TABEL MC: Wp 564.5, W0 3131.5, Wd 2276.0 -> 33.33.
    expect(moistureContent(564.5, 3131.5, 2276)!.toStringAsFixed(2), '33.33');
    expect(moistureContent(579, 2810, 1922)!.toStringAsFixed(2), '39.80');
    expect(moistureContent(564.5, null, 2276), isNull);
    expect(moistureContent(564.5, 564.5, 500), isNull);
  });

  test('refuses a weighing that cannot be, once all three are in', () {
    expect(weighingProblem(579, 2810, 1922), isNull);
    expect(weighingProblem(579, null, 1922), isNull);
    expect(weighingProblem(2810, 579, 600), WeighingProblem.wetNotHeavier);
    expect(weighingProblem(579, 2810, 2900), WeighingProblem.dryOutside);
  });

  test('reads a comma as the decimal point', () {
    expect(parseWeight('564,5'), 564.5);
    expect(parseWeight(' 3131.5 '), 3131.5);
    expect(parseWeight(''), isNull);
    expect(parseWeight('5,6,7')!.isNaN, isTrue);
    expect(parseWeight('200000')!.isNaN, isTrue);
  });

  group('hasReachedStage', () {
    const stages = [
      StageModel(id: 'r', key: 'RECEIVED', name: 'DITERIMA', sequenceOrder: 1),
      StageModel(id: 'w', key: 'WET_PREP', name: 'PREP BASAH', sequenceOrder: 2),
      StageModel(id: 'd', key: 'DRY_PREP', name: 'PREP KERING', sequenceOrder: 3),
    ];

    test('is true on the stage and past it', () {
      expect(hasReachedStage(stages, stages[1], wetPrepStageKey), isTrue);
      expect(hasReachedStage(stages, stages[2], wetPrepStageKey), isTrue);
    });

    test('is false before it, on no stage, or with no such stage', () {
      expect(hasReachedStage(stages, stages[0], wetPrepStageKey), isFalse);
      expect(hasReachedStage(stages, null, wetPrepStageKey), isFalse);
      expect(hasReachedStage(stages.sublist(0, 1), stages[2], wetPrepStageKey), isFalse);
    });
  });
}
