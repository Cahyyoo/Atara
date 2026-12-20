import '../models/pending_scan.dart';
import '../models/sample_identity.dart';
import 'api_exception.dart';
import 'api_service.dart';
import 'lab_code_notice_service.dart';
import 'offline_pack_service.dart';
import 'pending_scan_service.dart';
import 'session_service.dart';

class SyncOutcome {
  final int synced;
  final int rejected;

  /// True when the queue stopped because the network is still unavailable.
  final bool stoppedOffline;

  const SyncOutcome({
    this.synced = 0,
    this.rejected = 0,
    this.stoppedOffline = false,
  });
}

/// Sends queued work to the server, one at a time: every Sample ID first (a
/// stage move needs one), then the stage moves in the order they happened,
/// then the MC weighings (weighed from PREP BASAH on).
class ScanSyncService {
  static bool _isRunning = false;

  static Future<SyncOutcome> drain() async {
    // A connectivity change and an app resume can land together; only one
    // drain should be sending at a time or a scan could be posted twice.
    if (_isRunning) return const SyncOutcome();
    _isRunning = true;

    var synced = 0;
    var rejected = 0;
    var stoppedOffline = false;

    try {
      // Only this preparator's own work.
      //
      // The queue outlives a sign-out, and the server takes the preparator from
      // the session rather than from the body. So a handful of scans queued
      // offline by one preparator, drained after somebody else signs in on the
      // same handset, were being filed as that second preparator's work. The
      // scans are left in the queue for whoever actually made them.
      final preparatorId = (await SessionService.getUser())?.id;
      final queue = await PendingScanService.getFor(preparatorId);
      final ordered = [
        ...queue.where((scan) => scan.kind == PendingScan.kindIdentity),
        ...queue.where((scan) => scan.isStageMove),
        ...queue.where((scan) => scan.kind == PendingScan.kindWeights),
      ];

      for (final PendingScan scan in ordered) {
        // Rejected scans wait for the preparator, not for another attempt.
        if (scan.hasFailed) continue;

        try {
          await _send(scan);
          await PendingScanService.remove(scan.id);
          synced++;
        } on ApiException catch (error) {
          if (error.isServerUnavailable || error.isUnauthorized) {
            // Still no server, or the session has expired. Neither says anything
            // about the scan itself, so the queue is kept intact for a later
            // attempt. Order matters, so stop rather than skipping ahead.
            //
            // Treating a 401 as a refusal here would be the worst outcome: every
            // queued scan would be marked rejected because the token aged out,
            // and the preparator would have to sort real refusals from noise.
            stoppedOffline = true;
            break;
          }
          if (scan.isStageMove && error.isAlreadyRecorded) {
            // A timeout counts as offline, so a scan the server had already
            // saved was queued and sent again -- and then shown to the preparator
            // as refused. The sample is where the scan meant to put it.
            await PendingScanService.remove(scan.id);
            synced++;
            continue;
          }
          if (error.isRetryableConflict) {
            // A lost race: this scan arrived while another one was landing on
            // the same sample. The scan itself is sound, so it is left queued
            // and the drain stops to keep the order — but the network is fine,
            // so this is not the offline case above.
            break;
          }
          // The server answered and refused it — a stage-order clash, say, or
          // a 403 because the account is no longer a preparator. Surface it
          // instead of retrying forever; a 403 is final for every scan in the
          // queue, and each is left for the preparator to retry or discard.
          await PendingScanService.markFailed(scan.id, error.message);
          rejected++;
        }
      }
    } finally {
      _isRunning = false;
    }

    return SyncOutcome(
      synced: synced,
      rejected: rejected,
      stoppedOffline: stoppedOffline,
    );
  }

  static Future<void> _send(PendingScan scan) async {
    switch (scan.kind) {
      case PendingScan.kindIdentity:
        await _sendIdentity(scan);
      case PendingScan.kindWeights:
        final payload = scan.payload ?? const {};
        double? grams(String key) {
          final value = payload[key];
          return value is num ? value.toDouble() : null;
        }

        await ApiService.instance.updateSampleWeights(
          sampleCode: scan.sampleCode,
          wp: grams('wp'),
          w0: grams('w0'),
          wd: grams('wd'),
        );
      default:
        await ApiService.instance.scanUpdate(
          sampleCode: scan.sampleCode,
          stageId: scan.stageId,
          notes: scan.notes,
          force: scan.force,
          reason: scan.reason,
          // Dated when it was made, not when the signal came back.
          scannedAt: scan.queuedAt,
        );
    }
  }

  /// A Sample ID saved with no server, sent with the Lab Code the phone gave
  /// and the time the sample was received there. When the server had to give
  /// another code, the preparator is told.
  static Future<void> _sendIdentity(PendingScan scan) async {
    final payload = scan.payload ?? const <String, dynamic>{};
    final identity = SampleIdentity.tryFromJson({
      ...payload,
      'id': 'queued:${scan.sampleCode}',
    });
    if (identity == null) return;
    final subs = payload['subs'];
    final given = payload['labCode'] as String?;
    final check = await ApiService.instance.updateSampleIdentity(
      sampleCode: scan.sampleCode,
      identity: identity,
      subs: subs is List ? subs.whereType<String>().toList() : const [],
      labCode: given,
      receivedAt: scan.queuedAt,
    );
    final kept = check.identity?.labCode;
    if (given != null && kept != null && kept != given) {
      await LabCodeNoticeService.add(
        LabCodeNotice(sampleCode: scan.sampleCode, given: given, kept: kept),
      );
    }
    final packed = await OfflinePackService.find(scan.sampleCode);
    if (packed != null && check.identity != null) {
      await OfflinePackService.put(
        packed.withIdentity(
          check.identity!,
          sampleIdent: check.sampleIdent,
          labCode: kept,
        ),
      );
    }
  }
}
