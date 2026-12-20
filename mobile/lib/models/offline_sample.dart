import 'sample_identity.dart';
import 'sample_log_entry.dart';
import 'sample_model.dart';
import 'stage_model.dart';

/// One live sample as the phone keeps it for working with no signal, or with
/// the server down: the server's offline pack (`GET /samples/offline`), plus
/// whatever this phone has done to it since and not yet sent.
///
/// The whole identity is kept, as the identity form's own endpoint gives it;
/// [identHidden] says the lab admin keeps the Sample ID off the rest of the
/// app, and [toSample] honours that.
class OfflineSample {
  final String sampleCode;
  final String? labRecordId;
  final String? labCode;
  final String? sampleIdent;
  final bool identHidden;
  final String? placeId;
  final String? rockTypeId;
  final String? nonProdId;
  final String? pitId;
  final String? sirId;
  final String? bargingNo;
  final String? sequenceNo;
  final int? sampleNo;
  final int? sackCount;
  final bool needsMc;
  final List<String> subs;
  final String? stageId;
  final String? stageKey;
  final double? wp;
  final double? w0;
  final double? wd;

  const OfflineSample({
    required this.sampleCode,
    this.labRecordId,
    this.labCode,
    this.sampleIdent,
    this.identHidden = false,
    this.placeId,
    this.rockTypeId,
    this.nonProdId,
    this.pitId,
    this.sirId,
    this.bargingNo,
    this.sequenceNo,
    this.sampleNo,
    this.sackCount,
    this.needsMc = true,
    this.subs = const [],
    this.stageId,
    this.stageKey,
    this.wp,
    this.w0,
    this.wd,
  });

  /// A barcode the phone has never heard of, taken to be a new sample: no
  /// Sample ID, no stage. The server checks it when the work is sent.
  const OfflineSample.blank(this.sampleCode)
    : labRecordId = null,
      labCode = null,
      sampleIdent = null,
      identHidden = false,
      placeId = null,
      rockTypeId = null,
      nonProdId = null,
      pitId = null,
      sirId = null,
      bargingNo = null,
      sequenceNo = null,
      sampleNo = null,
      sackCount = null,
      needsMc = true,
      subs = const [],
      stageId = null,
      stageKey = null,
      wp = null,
      w0 = null,
      wd = null;

  bool get hasSampleIdent => sampleIdent != null;

  static String? _text(Object? value) => value is String ? value : null;
  static int? _int(Object? value) => value is num ? value.toInt() : null;
  static double? _double(Object? value) =>
      value is num ? value.toDouble() : null;

  /// Null when the entry has no barcode: nothing could be found by it.
  static OfflineSample? tryFromJson(Object? json) {
    if (json is! Map) return null;
    final code = json['sampleCode'];
    if (code is! String || code.isEmpty) return null;
    final sequenceNo = json['sequenceNo'];
    final subs = json['subs'];
    return OfflineSample(
      sampleCode: code,
      labRecordId: _text(json['labRecordId']),
      labCode: _text(json['labCode']),
      sampleIdent: _text(json['sampleIdent']),
      identHidden: json['identHidden'] == true,
      placeId: _text(json['placeId']),
      rockTypeId: _text(json['rockTypeId']),
      nonProdId: _text(json['nonProdId']),
      pitId: _text(json['pitId']),
      sirId: _text(json['sirId']),
      bargingNo: _text(json['bargingNo']),
      sequenceNo: sequenceNo is num || sequenceNo is String
          ? '$sequenceNo'
          : null,
      sampleNo: _int(json['sampleNo']),
      sackCount: _int(json['sackCount']),
      needsMc: json['needsMc'] != false,
      subs: subs is List ? subs.whereType<String>().toList() : const [],
      stageId: _text(json['stageId']),
      stageKey: _text(json['stageKey']),
      wp: _double(json['wp']),
      w0: _double(json['w0']),
      wd: _double(json['wd']),
    );
  }

  Map<String, dynamic> toJson() => {
    'sampleCode': sampleCode,
    'labRecordId': labRecordId,
    'labCode': labCode,
    'sampleIdent': sampleIdent,
    'identHidden': identHidden,
    'placeId': placeId,
    'rockTypeId': rockTypeId,
    'nonProdId': nonProdId,
    'pitId': pitId,
    'sirId': sirId,
    'bargingNo': bargingNo,
    'sequenceNo': sequenceNo,
    'sampleNo': sampleNo,
    'sackCount': sackCount,
    'needsMc': needsMc,
    'subs': subs,
    'stageId': stageId,
    'stageKey': stageKey,
    'wp': wp,
    'w0': w0,
    'wd': wd,
  };

  /// The identity the form edits: always whole, as the form's endpoint is.
  SampleIdentity toIdentity() => SampleIdentity(
    labRecordId: labRecordId ?? 'offline:$sampleCode',
    labCode: labCode,
    placeId: placeId,
    rockTypeId: rockTypeId,
    nonProdId: nonProdId,
    pitId: pitId,
    sirId: sirId,
    bargingNo: bargingNo,
    sequenceNo: sequenceNo,
    sampleNo: sampleNo,
    sackCount: sackCount,
    needsMc: needsMc,
  );

  /// This sample filled in or corrected on the phone: the parts from
  /// [identity], the Sample ID they compose, and the Lab Code the phone gave.
  OfflineSample withIdentity(
    SampleIdentity identity, {
    required String? sampleIdent,
    required String? labCode,
    List<String> addedSubs = const [],
  }) {
    return OfflineSample(
      sampleCode: sampleCode,
      labRecordId: labRecordId,
      labCode: labCode,
      sampleIdent: sampleIdent,
      identHidden: identHidden,
      placeId: identity.placeId,
      rockTypeId: identity.rockTypeId,
      nonProdId: identity.nonProdId,
      pitId: identity.pitId,
      sirId: identity.sirId,
      bargingNo: identity.bargingNo,
      sequenceNo: identity.sequenceNo,
      sampleNo: identity.sampleNo,
      sackCount: identity.sackCount,
      needsMc: identity.needsMc,
      subs: {...subs, ...addedSubs}.toList(),
      stageId: stageId,
      stageKey: stageKey,
      wp: wp,
      w0: w0,
      wd: wd,
    );
  }

  /// This sample moved to [stage] on the phone.
  OfflineSample onStage(StageModel stage) => _copy(stage: stage);

  /// This sample weighed on the phone. A null weight keeps the one known.
  OfflineSample withWeights({double? wp, double? w0, double? wd}) =>
      _copy(wp: wp, w0: w0, wd: wd);

  OfflineSample _copy({StageModel? stage, double? wp, double? w0, double? wd}) {
    return OfflineSample(
      sampleCode: sampleCode,
      labRecordId: labRecordId,
      labCode: labCode,
      sampleIdent: sampleIdent,
      identHidden: identHidden,
      placeId: placeId,
      rockTypeId: rockTypeId,
      nonProdId: nonProdId,
      pitId: pitId,
      sirId: sirId,
      bargingNo: bargingNo,
      sequenceNo: sequenceNo,
      sampleNo: sampleNo,
      sackCount: sackCount,
      needsMc: needsMc,
      subs: subs,
      stageId: stage?.id ?? stageId,
      stageKey: stage == null ? stageKey : stage.key,
      wp: wp ?? this.wp,
      w0: w0 ?? this.w0,
      wd: wd ?? this.wd,
    );
  }

  /// The sample page's model, marked as the phone's own copy. [stage] is the
  /// stage list's entry for [stageId]; [logs] whatever history the phone has.
  SampleModel toSample({
    StageModel? stage,
    List<SampleLogEntry> logs = const [],
    String createdByName = '',
  }) {
    final identity = toIdentity();
    return SampleModel(
      id: labRecordId ?? 'offline:$sampleCode',
      sampleCode: sampleCode,
      sampleIdent: identHidden ? null : sampleIdent,
      identity: identHidden
          ? SampleIdentity(
              labRecordId: identity.labRecordId,
              labCode: labCode,
              needsMc: needsMc,
            )
          : identity,
      hasSampleIdent: hasSampleIdent,
      identHidden: identHidden && hasSampleIdent,
      status: stage == null ? SampleStatus.pending : SampleStatus.inProgress,
      currentStage: stage,
      createdByName: createdByName,
      updatedAt: DateTime.now(),
      logs: logs,
      isFromCache: true,
    );
  }
}
