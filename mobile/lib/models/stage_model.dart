class StageModel {
  final String id;

  /// Stable key the translations hang on; null on a stage that has none.
  final String? key;

  /// The stored wording, shown wherever no translation covers the key.
  final String name;
  final int sequenceOrder;
  final String? description;

  const StageModel({
    required this.id,
    this.key,
    required this.name,
    required this.sequenceOrder,
    this.description,
  });

  Map<String, dynamic> toJson() {
    return {
      'id': id,
      'key': key,
      'name': name,
      'sequenceOrder': sequenceOrder,
      'description': description,
    };
  }

  factory StageModel.fromJson(Map<String, dynamic> json) {
    return StageModel(
      id: json['id'] as String,
      // Absent in anything an older build cached, which must still read.
      key: json['key'] as String?,
      name: json['name'] as String,
      sequenceOrder: json['sequenceOrder'] as int,
      description: json['description'] as String?,
    );
  }
}

/// The furthest stage a preparator moves a sample from the app. ANALISA
/// follows on its own once the analyst saves the results, and the server
/// refuses a scan past this (STAGE_BEYOND_LIMIT) whatever the phone sends.
const preparatorLastStageKey = 'DRY_PREP';

/// The sequenceOrder of [preparatorLastStageKey] in [stages], or null when the
/// list has no such stage (an older server): then nothing is held back here
/// and the server decides.
int? preparatorStageLimit(List<StageModel> stages) {
  for (final stage in stages) {
    if (stage.key == preparatorLastStageKey) return stage.sequenceOrder;
  }
  return null;
}

/// The stages a preparator may pick: up to [preparatorLastStageKey].
List<StageModel> preparatorStages(List<StageModel> stages) {
  final limit = preparatorStageLimit(stages);
  if (limit == null) return stages;
  return stages.where((stage) => stage.sequenceOrder <= limit).toList();
}
