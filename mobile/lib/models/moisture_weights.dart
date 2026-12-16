/// A sample's moisture-content weighing as the server holds it: Wp, W0 and
/// the settled Wd, in grams. The dry weighings Wd was settled from (W17, W19,
/// ...) stay on the phone.
class MoistureWeights {
  const MoistureWeights({
    required this.wp,
    required this.w0,
    required this.wd,
    this.locked = false,
    this.ready = true,
  });

  final double? wp;
  final double? w0;
  final double? wd;

  /// In FINAL REPORT: shown, not changed.
  final bool locked;

  /// Whether the sample has reached PREP BASAH, where it is weighed.
  final bool ready;

  static double? _grams(Object? value) => value is num ? value.toDouble() : null;

  factory MoistureWeights.fromJson(Map<String, dynamic> json) {
    return MoistureWeights(
      wp: _grams(json['wp']),
      w0: _grams(json['w0']),
      wd: _grams(json['wd']),
      locked: json['locked'] == true,
      ready: json['ready'] != false,
    );
  }
}
