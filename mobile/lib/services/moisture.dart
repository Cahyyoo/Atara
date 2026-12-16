/// The moisture-content weighing, as the lab's TABEL MC works it out.
///
///   MC = (W0 − Wd) × 100 / (W0 − Wp)
///
/// Wp the pan, W0 the pan with the wet sample, Wd the pan with the dried one.
/// The same rule as the website's `mc.ts`, so the phone shows the figure the
/// Formulir Analysis Result will print.
library;

/// The hour of the first dry weighing, and how many hours apart they are:
/// W17, W19, W21, ...
const int firstDryHour = 17;
const int dryHourStep = 2;

/// Two dry weighings in a row this close, in grams, and the sample is dry.
const double dryWeightTolerance = 5;

/// The name of the [index]th dry weighing: W17, W19, W21, ...
String dryWeighingLabel(int index) => 'W${firstDryHour + dryHourStep * index}';

/// The difference between two weighings, in whole hundredths of a gram, so
/// 5.00 reads as 5.00 however the decimals were typed.
int _centigrams(double a, double b) => ((a - b).abs() * 100).round();

/// Whether two weighings in a row agree: no more than 5 g apart.
bool dryWeighingsAgree(double previous, double next) =>
    _centigrams(previous, next) <= dryWeightTolerance * 100;

/// Where the dry weighings stand.
class DrySettling {
  const DrySettling({required this.fields, this.wd, this.settledAt});

  /// How many dry weighings to ask for: two to start with, and one more for
  /// every pair in a row that is still more than 5 g apart.
  final int fields;

  /// The settled Wd: the later of the first two in a row that agree. Null
  /// until then.
  final double? wd;

  /// The index of the weighing that became [wd].
  final int? settledAt;
}

/// Walks the dry weighings in order. W17 and W19 are compared first; while
/// two in a row are more than 5 g apart the next one is asked for and
/// compared with the one before it. The first one within 5 g of the one
/// before it is Wd. A weighing not yet filled in stops the walk there, and
/// anything typed past the fields still asked for is not read.
DrySettling settleDryWeight(List<double?> readings) {
  var fields = 2;
  for (var i = 1; i < fields; i++) {
    final previous = i - 1 < readings.length ? readings[i - 1] : null;
    final next = i < readings.length ? readings[i] : null;
    if (previous == null || next == null) break;
    if (dryWeighingsAgree(previous, next)) {
      return DrySettling(fields: fields, wd: next, settledAt: i);
    }
    fields += 1;
  }
  return DrySettling(fields: fields);
}

/// Moisture content, %. Null while a weight is missing, or when the pan
/// weighs as much as the wet sample and there is nothing to divide by.
double? moistureContent(double? wp, double? w0, double? wd) {
  if (wp == null || w0 == null || wd == null) return null;
  final wet = w0 - wp;
  if (wet == 0) return null;
  return (w0 - wd) * 100 / wet;
}

/// Why a weighing cannot be, once all three are in. Partial weighings pass.
enum WeighingProblem {
  /// W0 is not heavier than Wp.
  wetNotHeavier,

  /// Wd does not lie between Wp and W0.
  dryOutside,
}

WeighingProblem? weighingProblem(double? wp, double? w0, double? wd) {
  if (wp == null || w0 == null || wd == null) return null;
  if (w0 <= wp) return WeighingProblem.wetNotHeavier;
  if (wd < wp || wd > w0) return WeighingProblem.dryOutside;
  return null;
}

/// The largest weight the server takes, in grams.
const double maxWeight = 100000;

/// A typed weight in grams, a comma read as the decimal point ("564,5").
/// Null when the box is empty; [double.nan] when it is not a weight at all.
double? parseWeight(String text) {
  final trimmed = text.trim();
  if (trimmed.isEmpty) return null;
  final value = double.tryParse(trimmed.replaceAll(',', '.'));
  if (value == null || value < 0 || value > maxWeight) return double.nan;
  return value;
}
