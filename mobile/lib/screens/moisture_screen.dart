import 'package:flutter/cupertino.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../l10n/app_localizations.dart';
import '../models/moisture_weights.dart';
import '../models/pending_scan.dart';
import '../providers/pending_scans_provider.dart';
import '../providers/session_provider.dart';
import '../services/api_error_text.dart';
import '../services/api_exception.dart';
import '../services/api_service.dart';
import '../services/moisture.dart';
import '../services/offline_pack_service.dart';
import '../services/pending_scan_service.dart';
import '../theme/app_theme.dart';
import '../widgets/app_primitives.dart';
import '../widgets/ios/app_page.dart';
import '../widgets/ios/app_toast.dart';
import '../widgets/ios/inset_section.dart';
import '../widgets/ios/ios_button.dart';
import '../widgets/status_view.dart';

/// The moisture-content weighing of one sample, as the lab's TABEL MC has it:
/// the pan (Wp), the pan with the wet sample (W0), and the pan with the dried
/// one (Wd), with MC worked out from the three.
///
/// Wd is settled here. The sample is weighed every two hours from W17; W17 and
/// W19 are compared, and while two in a row are more than 5 g apart the next
/// weighing is asked for. The first one within 5 g of the one before it is Wd.
/// Only Wd goes to the server: the weighings it was settled from stay on this
/// screen. Pops `true` once saved.
class MoistureScreen extends ConsumerStatefulWidget {
  const MoistureScreen({
    super.key,
    required this.sampleCode,
    @visibleForTesting this.fetchWeights,
    @visibleForTesting this.saveWeights,
  });

  final String sampleCode;

  /// The two network calls, isolated so a test can answer them; null in every
  /// production call site, as on SampleIdentityScreen.
  final Future<MoistureWeights> Function(String sampleCode)? fetchWeights;
  final Future<MoistureWeights> Function({double? wp, double? w0, double? wd})?
  saveWeights;

  @override
  ConsumerState<MoistureScreen> createState() => _MoistureScreenState();
}

enum _LoadState { loading, error, loaded }

class _MoistureScreenState extends ConsumerState<MoistureScreen> {
  _LoadState _loadState = _LoadState.loading;
  String? _loadError;

  /// The weighing as the server last had it.
  MoistureWeights? _stored;

  final _wp = TextEditingController();
  final _w0 = TextEditingController();

  /// W17, W19, ...: one box per dry weighing asked for so far.
  final List<TextEditingController> _dry = [];

  bool _isSaving = false;
  String? _saveError;

  @override
  void initState() {
    super.initState();
    _wp.addListener(_changed);
    _w0.addListener(_changed);
    _load();
  }

  @override
  void dispose() {
    for (final controller in [_wp, _w0, ..._dry]) {
      controller.dispose();
    }
    super.dispose();
  }

  void _changed() {
    if (mounted) setState(() => _saveError = null);
  }

  Future<void> _load() async {
    // Called from initState too, where neither setState nor an inherited
    // lookup is allowed yet.
    if (_loadState != _LoadState.loading) {
      setState(() {
        _loadState = _LoadState.loading;
        _loadError = null;
      });
    }
    try {
      final fetch = widget.fetchWeights ?? ApiService.instance.getSampleWeights;
      MoistureWeights weights;
      try {
        weights = await fetch(widget.sampleCode);
      } on ApiException catch (error) {
        if (!error.isServerUnavailable) rethrow;
        weights = await _weightsOnPhone();
      }
      if (!mounted) return;
      _stored = weights;
      _wp.text = _gramsText(weights.wp);
      _w0.text = _gramsText(weights.w0);
      setState(() => _loadState = _LoadState.loaded);
    } on ApiException catch (error) {
      if (!mounted) return;
      final l10n = AppLocalizations.of(context)!;
      setState(() {
        _loadState = _LoadState.error;
        _loadError = error.isNotFound
            ? l10n.sampleNotRegistered
            : apiErrorText(l10n, error);
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loadState = _LoadState.error;
        _loadError = AppLocalizations.of(context)!.unexpectedError;
      });
    }
  }

  static String _gramsText(double? grams) {
    if (grams == null) return '';
    // 564.5 rather than 564.50, 2276 rather than 2276.0.
    return grams == grams.roundToDouble()
        ? grams.toStringAsFixed(0)
        : grams.toString();
  }

  /// The box for the [index]th dry weighing, made the first time it is asked for.
  TextEditingController _dryBox(int index) {
    while (_dry.length <= index) {
      _dry.add(TextEditingController()..addListener(_changed));
    }
    return _dry[index];
  }

  bool get _locked => _stored?.locked == true || _stored?.ready == false;

  /// The stages a sample is weighed in: PREP BASAH on. FINAL REPORT is not on
  /// the phone at all.
  static const _weighedIn = {'WET_PREP', 'DRY_PREP', 'ANALYSIS', 'REPORT'};

  /// The weighing as the phone's copy has it, with no server: the server's
  /// last answer and whatever this phone has saved since.
  Future<MoistureWeights> _weightsOnPhone() async {
    final packed = await OfflinePackService.find(widget.sampleCode);
    return MoistureWeights(
      wp: packed?.wp,
      w0: packed?.w0,
      wd: packed?.wd,
      ready: _weighedIn.contains(packed?.stageKey),
    );
  }

  /// Keeps the weighing on the phone, to be sent when the server can be
  /// reached, and on the phone's copy of the sample at once.
  Future<void> _queue(double? wp, double? w0, double? wd) async {
    final code = widget.sampleCode;
    final now = DateTime.now();
    await PendingScanService.putEdit(
      PendingScan(
        id: '${now.microsecondsSinceEpoch}-$code-weights',
        sampleCode: code,
        stageId: '',
        stageKey: PendingScan.weightsKey,
        stageName: AppLocalizations.of(context)!.mcTitle,
        queuedAt: now,
        preparatorId: ref.read(sessionProvider).valueOrNull?.id,
        kind: PendingScan.kindWeights,
        payload: {'wp': wp, 'w0': w0, 'wd': wd},
      ),
    );
    final packed = await OfflinePackService.find(code);
    if (packed != null) {
      await OfflinePackService.put(packed.withWeights(wp: wp, w0: w0, wd: wd));
    }
    await ref.read(pendingScansProvider.notifier).refresh();
  }

  Future<void> _save(double? wp, double? w0, double? wd) async {
    final l10n = AppLocalizations.of(context)!;
    setState(() {
      _isSaving = true;
      _saveError = null;
    });
    try {
      var queued = false;
      try {
        final save = widget.saveWeights;
        if (save != null) {
          await save(wp: wp, w0: w0, wd: wd);
        } else {
          await ApiService.instance.updateSampleWeights(
            sampleCode: widget.sampleCode,
            wp: wp,
            w0: w0,
            wd: wd,
          );
        }
      } on ApiException catch (error) {
        if (!error.isServerUnavailable) rethrow;
        // No signal, or the server is down: kept here and sent later.
        await _queue(wp, w0, wd);
        queued = true;
      }
      if (!mounted) return;
      AppToast.show(
        context,
        queued ? l10n.savedOnPhone : l10n.mcSaved,
        icon: queued
            ? CupertinoIcons.cloud_upload
            : CupertinoIcons.checkmark_circle,
      );
      Navigator.of(context).pop(true);
    } on ApiException catch (error) {
      if (!mounted) return;
      setState(() => _saveError = apiErrorText(l10n, error));
    } catch (_) {
      if (!mounted) return;
      setState(() => _saveError = l10n.unexpectedError);
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final title = l10n.mcTitle;

    // AppModalPage in every state, so the bar never changes kind mid-life.
    switch (_loadState) {
      case _LoadState.loading:
        return AppModalPage(
          title: title,
          child: const Center(child: CupertinoActivityIndicator()),
        );
      case _LoadState.error:
        return AppModalPage(
          title: title,
          child: StatusView(
            icon: CupertinoIcons.wifi_slash,
            tone: context.palette.danger,
            liveRegion: true,
            title: l10n.loadFailed,
            message: _loadError,
            action: AppButton(
              label: l10n.tryAgain,
              icon: CupertinoIcons.refresh,
              onPressed: _load,
            ),
          ),
        );
      case _LoadState.loaded:
        return AppModalPage(title: title, child: _buildForm(l10n));
    }
  }

  Widget _buildForm(AppLocalizations l10n) {
    final palette = context.palette;
    final stored = _stored!;

    final wp = parseWeight(_wp.text);
    final w0 = parseWeight(_w0.text);
    final typed = [for (final box in _dry) parseWeight(box.text)];
    // Unreadable boxes count as empty for the walk; they are flagged below.
    final settling = settleDryWeight([
      for (final value in typed) value == null || value.isNaN ? null : value,
    ]);
    final asked = [for (var i = 0; i < settling.fields; i++) _dryBox(i)];

    final unreadable = [
      wp,
      w0,
      for (var i = 0; i < settling.fields && i < typed.length; i++) typed[i],
    ].any((value) => value != null && value.isNaN);
    final wpValue = wp == null || wp.isNaN ? null : wp;
    final w0Value = w0 == null || w0.isNaN ? null : w0;
    final wd = settling.wd ?? stored.wd;
    final mc = moistureContent(wpValue, w0Value, wd);
    final problem = weighingProblem(wpValue, w0Value, wd);

    final changed =
        wpValue != stored.wp ||
        w0Value != stored.w0 ||
        (settling.wd != null && settling.wd != stored.wd);
    final canSave =
        !_locked && changed && !unreadable && problem == null && !_isSaving;

    final readOnly = _locked;

    return ListView(
      padding: const EdgeInsets.fromLTRB(
        AppSpacing.lg,
        AppSpacing.lg,
        AppSpacing.lg,
        AppSpacing.xxl,
      ),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      children: [
        InsetSection(
          children: [
            InsetCustomRow(
              padding: const EdgeInsets.all(AppSpacing.lg),
              child: SampleCodeText(widget.sampleCode, large: true),
            ),
          ],
        ),
        if (_locked) ...[
          ToneBanner(
            dense: true,
            icon: CupertinoIcons.lock_fill,
            tone: palette.warning,
            title: stored.locked ? l10n.mcLocked : l10n.mcNotReady,
          ),
          const SizedBox(height: AppSpacing.lg),
        ],
        InsetSection(
          header: l10n.mcWeighing,
          children: [
            _WeightRow(label: l10n.mcWp, controller: _wp, readOnly: readOnly),
            _WeightRow(label: l10n.mcW0, controller: _w0, readOnly: readOnly),
          ],
        ),
        InsetSection(
          header: l10n.mcDrySection,
          footer: l10n.mcDryHelp,
          children: [
            for (var i = 0; i < asked.length; i++)
              _WeightRow(
                label: dryWeighingLabel(i),
                controller: asked[i],
                readOnly: readOnly,
                highlighted: settling.settledAt == i,
              ),
            if (_dryStatus(l10n, settling, typed) case final status?)
              InsetCustomRow(
                child: Text(
                  status,
                  style: AppText.subhead.copyWith(
                    color: settling.wd != null
                        ? palette.success.foreground
                        : palette.secondaryLabel,
                  ),
                ),
              ),
          ],
        ),
        InsetSection(
          header: l10n.mcResult,
          footer: settling.wd == null && stored.wd != null
              ? l10n.mcWdStored
              : null,
          children: [
            _ValueRow(label: l10n.mcWd, value: wd == null ? '—' : _gramsText(wd)),
            _ValueRow(
              label: l10n.mcValue,
              value: mc == null ? '—' : mc.toStringAsFixed(2),
              emphasised: true,
            ),
          ],
        ),
        for (final message in [
          if (unreadable) l10n.mcNotNumber,
          if (problem == WeighingProblem.wetNotHeavier) l10n.mcWetNotHeavier,
          if (problem == WeighingProblem.dryOutside) l10n.mcDryOutside,
          ?_saveError,
        ]) ...[
          ToneBanner(
            icon: CupertinoIcons.exclamationmark_circle,
            tone: palette.danger,
            title: message,
          ),
          const SizedBox(height: AppSpacing.lg),
        ],
        if (!readOnly)
          AppButton(
            label: l10n.mcSave,
            icon: CupertinoIcons.checkmark_alt,
            isBusy: _isSaving,
            onPressed: canSave
                ? () => _save(wpValue, w0Value, settling.wd)
                : null,
          ),
      ],
    );
  }

  /// What the last pair compared says: settled, or which weighing comes next.
  /// Null until two in a row are filled in.
  String? _dryStatus(
    AppLocalizations l10n,
    DrySettling settling,
    List<double?> typed,
  ) {
    String diff(int later) =>
        (typed[later]! - typed[later - 1]!).abs().toStringAsFixed(2);
    final settledAt = settling.settledAt;
    if (settledAt != null) {
      return l10n.mcDrySettled(
        dryWeighingLabel(settledAt),
        dryWeighingLabel(settledAt - 1),
        diff(settledAt),
      );
    }
    // More than two boxes means a pair disagreed: the last one asked for is
    // the weighing to make, after the pair before it.
    if (settling.fields <= 2) return null;
    final later = settling.fields - 2;
    return l10n.mcDryNext(
      dryWeighingLabel(later),
      dryWeighingLabel(later - 1),
      diff(later),
      dryWeighingLabel(later + 1),
    );
  }
}

/// A weight in grams: the label on the left, the box on the right.
class _WeightRow extends StatelessWidget {
  const _WeightRow({
    required this.label,
    required this.controller,
    required this.readOnly,
    this.highlighted = false,
  });

  final String label;
  final TextEditingController controller;
  final bool readOnly;

  /// The weighing that became Wd.
  final bool highlighted;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final unreadable = parseWeight(controller.text)?.isNaN == true;
    final color = unreadable
        ? palette.danger.foreground
        : highlighted
        ? palette.success.foreground
        : palette.label;
    return InsetCustomRow(
      child: Row(
        children: [
          Expanded(
            child: Text(label, style: AppText.body.copyWith(color: color)),
          ),
          const SizedBox(width: AppSpacing.md),
          SizedBox(
            width: 140,
            child: CupertinoTextField.borderless(
              controller: controller,
              readOnly: readOnly,
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              textAlign: TextAlign.end,
              maxLength: 10,
              maxLengthEnforcement: MaxLengthEnforcement.enforced,
              inputFormatters: [
                FilteringTextInputFormatter.allow(RegExp(r'[0-9.,]')),
              ],
              placeholder: '—',
              placeholderStyle: AppText.body.copyWith(
                color: palette.tertiaryLabel,
              ),
              style: AppText.body.copyWith(
                color: color,
                fontFamily: AppText.monoFamily,
              ),
              padding: EdgeInsets.zero,
            ),
          ),
        ],
      ),
    );
  }
}

/// A worked-out figure, read only.
class _ValueRow extends StatelessWidget {
  const _ValueRow({
    required this.label,
    required this.value,
    this.emphasised = false,
  });

  final String label;
  final String value;
  final bool emphasised;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final style = emphasised ? AppText.headline : AppText.body;
    return InsetCustomRow(
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: AppText.subhead.copyWith(color: palette.secondaryLabel),
            ),
          ),
          const SizedBox(width: AppSpacing.md),
          Text(
            value,
            style: style.copyWith(
              color: palette.label,
              fontFamily: AppText.monoFamily,
            ),
          ),
        ],
      ),
    );
  }
}
