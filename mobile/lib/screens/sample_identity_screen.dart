import 'dart:async';

import 'package:flutter/cupertino.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../l10n/app_localizations.dart';
import '../models/master_option.dart';
import '../models/offline_sample.dart';
import '../models/pending_scan.dart';
import '../models/sample_identity.dart';
import '../providers/master_options_provider.dart';
import '../providers/pending_scans_provider.dart';
import '../providers/session_provider.dart';
import '../services/api_error_text.dart';
import '../services/api_exception.dart';
import '../services/api_service.dart';
import '../services/offline_pack_service.dart';
import '../services/pending_scan_service.dart';
import '../services/sample_ident.dart';
import '../services/stage_cache_service.dart';
import '../theme/app_theme.dart';
import '../widgets/app_primitives.dart';
import '../widgets/ios/app_page.dart';
import '../widgets/ios/app_toast.dart';
import '../widgets/ios/inset_section.dart';
import '../widgets/ios/ios_button.dart';
import '../widgets/master_option_picker.dart';
import '../widgets/status_view.dart';

/// Fills in or corrects a barcode's Sample ID: the phone's version of the
/// identity form the Database role uses on the website.
///
/// The same nine parts, in the same order and under the same names, composed
/// into the same id — previewed as it is typed, checked against every other
/// sample before it can be saved, and saved by barcode. Pops `true` once a
/// change is saved.
///
/// The sample is always read fresh from the server on the way in. An identity
/// edited from a cached copy could quietly put back parts somebody else had
/// already corrected, and saving needs the server anyway.
class SampleIdentityScreen extends ConsumerStatefulWidget {
  const SampleIdentityScreen({
    super.key,
    required this.sampleCode,
    @visibleForTesting this.fetchIdentity,
    @visibleForTesting this.submitIdentity,
  });

  final String sampleCode;

  /// The two network calls, isolated so a test can answer them; null in every
  /// production call site. The same seam UpdateStatusScreen has, for the same
  /// reason: ApiService is a singleton with no other way in.
  final Future<IdentitySnapshot> Function(String sampleCode)? fetchIdentity;
  final Future<IdentityCheck> Function(
    SampleIdentity identity, {
    required bool dryRun,
    required List<String> subs,
  })?
  submitIdentity;

  @override
  ConsumerState<SampleIdentityScreen> createState() =>
      _SampleIdentityScreenState();
}

enum _LoadState { loading, error, loaded }

/// The typed parts that are numbers, with the bound each is checked against.
enum _NumberField {
  sampleNo(999999),
  sackCount(99999);

  const _NumberField(this.max);

  final int max;
}

class _SampleIdentityScreenState extends ConsumerState<SampleIdentityScreen> {
  _LoadState _loadState = _LoadState.loading;
  String? _loadError;

  /// The identity as the server last had it: what "changed" is measured from.
  SampleIdentity? _initial;
  String? _initialIdent;

  final Map<MasterKind, String?> _picked = {};
  final _barging = TextEditingController();

  /// "No Sample": text, though mostly a number.
  final _sequence = TextEditingController();
  final Map<_NumberField, TextEditingController> _numbers = {
    for (final field in _NumberField.values) field: TextEditingController(),
  };

  /// The sub-samples it already has. Deleting one, with the results it may
  /// hold, is done on the website.
  List<String> _existingSubs = const [];

  /// "Sub Control": every sub-sample on the lab admin's list, or none of them.
  bool _subControl = false;

  /// "MC": whether the sample's moisture content is weighed. Ticked unless
  /// someone unticked it before.
  bool _needsMc = true;

  /// The sub-samples typed for this sample alone, never added to the list.
  final Set<String> _ownSubs = {};

  /// The server's answer for the identity as it stood when last checked.
  IdentityCheck? _check;
  bool _isChecking = false;
  Timer? _debounce;

  /// Which check is the latest: typing fires one per pause, and a slow early
  /// answer must not land last and clear a clash a later one found.
  int _checkSeq = 0;

  bool _isSaving = false;
  String? _saveError;

  /// Opened from the phone's copy, with no signal or no server: a save is
  /// queued and sent when the server can be reached (OfflinePackService).
  bool _offline = false;

  @override
  void initState() {
    super.initState();
    _barging.addListener(_changed);
    _sequence.addListener(_changed);
    for (final controller in _numbers.values) {
      controller.addListener(_changed);
    }
    _load();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _barging.dispose();
    _sequence.dispose();
    for (final controller in _numbers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    // Called from initState too, where there is nothing to reset yet and
    // neither setState nor an inherited lookup is allowed.
    if (_loadState != _LoadState.loading) {
      setState(() {
        _loadState = _LoadState.loading;
        _loadError = null;
      });
    }
    try {
      // The form's own endpoint, never the sample lookup: the lab admin may
      // keep Sample IDs off the app, but whoever fills one in sees it. And
      // never the cache — see the class.
      final fetch =
          widget.fetchIdentity ?? ApiService.instance.getSampleIdentity;
      IdentitySnapshot snapshot;
      try {
        snapshot = await fetch(widget.sampleCode);
        _offline = false;
      } on ApiException catch (error) {
        if (!error.isServerUnavailable) rethrow;
        // No server: the phone's copy, or -- for a barcode it has never
        // seen -- a new sample with nothing filled in yet.
        final packed =
            await OfflinePackService.find(widget.sampleCode) ??
            OfflineSample.blank(widget.sampleCode);
        snapshot = IdentitySnapshot(
          sampleIdent: packed.sampleIdent,
          identity: packed.toIdentity(),
          subs: packed.subs,
        );
        _offline = true;
      }
      if (!mounted) return;
      final identity = snapshot.identity;
      _initial = identity;
      _initialIdent = snapshot.sampleIdent;
      _needsMc = identity.needsMc;
      _existingSubs = snapshot.subs;
      // The lab admin may have changed the lists since they were fetched.
      ref.invalidate(masterOptionsProvider);
      _picked
        ..[MasterKind.place] = identity.placeId
        ..[MasterKind.rockType] = identity.rockTypeId
        ..[MasterKind.nonProd] = identity.nonProdId
        ..[MasterKind.sir] = identity.sirId
        ..[MasterKind.pit] = identity.pitId;
      _barging.text = identity.bargingNo ?? '';
      _sequence.text = identity.sequenceNo ?? '';
      _numbers[_NumberField.sampleNo]!.text =
          identity.sampleNo?.toString() ?? '';
      _numbers[_NumberField.sackCount]!.text =
          identity.sackCount?.toString() ?? '';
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
      final l10n = AppLocalizations.of(context)!;
      setState(() {
        _loadState = _LoadState.error;
        _loadError = l10n.unexpectedError;
      });
    }
  }

  /// The number typed into [field], null when empty, or [_invalid] when it is
  /// not a whole number within the field's bound.
  static const int _invalid = -1;

  int? _numberOf(_NumberField field) {
    final text = _numbers[field]!.text.trim();
    if (text.isEmpty) return null;
    final value = int.tryParse(text);
    if (value == null || value < 0 || value > field.max) return _invalid;
    return value;
  }

  bool get _bargingTooLong => _barging.text.trim().length > 32;

  bool get _isValid =>
      !_bargingTooLong &&
      _NumberField.values.every((field) => _numberOf(field) != _invalid);

  /// The identity as the form holds it now, or null while a part is invalid.
  SampleIdentity? get _current {
    if (!_isValid || _initial == null) return null;
    final barging = _barging.text.trim();
    final sequence = _sequence.text.trim();
    return SampleIdentity(
      labRecordId: _initial!.labRecordId,
      labCode: _initial!.labCode,
      placeId: _picked[MasterKind.place],
      rockTypeId: _picked[MasterKind.rockType],
      nonProdId: _picked[MasterKind.nonProd],
      sirId: _picked[MasterKind.sir],
      pitId: _picked[MasterKind.pit],
      bargingNo: barging.isEmpty ? null : barging,
      sequenceNo: sequence.isEmpty ? null : sequence,
      sampleNo: _numberOf(_NumberField.sampleNo),
      sackCount: _numberOf(_NumberField.sackCount),
      needsMc: _needsMc,
    );
  }

  List<MasterOption> get _options =>
      ref.read(masterOptionsProvider).valueOrNull ?? const [];

  /// The sub-sample list, as the lab admin keeps it, for this sample's
  /// non-production code (no -20 for CS or TP).
  List<String> get _listedSubs =>
      subControlCodes(_options, codeOf(_options, _picked[MasterKind.nonProd]));

  /// A barging sample is given its nine sub-samples by the server, so it has
  /// no Sub Control of its own.
  bool get _isBarging =>
      codeOf(_options, _picked[MasterKind.nonProd]) == bargingCode;

  /// The codes to be made when the identity is saved.
  Set<String> get _newSubs => {
    if (_subControl && !_isBarging) ..._listedSubs,
    ..._ownSubs,
  }..removeAll(_existingSubs);

  bool get _isDirty {
    if (_newSubs.isNotEmpty) return true;
    final current = _current;
    if (current == null || _initial == null) return _initial != null;
    if (current.needsMc != _initial!.needsMc) return true;
    final a = current.toPayload();
    final b = _initial!.toPayload();
    return a.keys.any((key) => a[key] != b[key]);
  }

  /// Every edit: redraw the preview now, ask the server once typing pauses.
  void _changed() {
    if (_loadState != _LoadState.loaded) return;
    setState(() {
      _saveError = null;
      _check = null;
    });
    _debounce?.cancel();
    final current = _current;
    if (current == null || !_isDirty) {
      setState(() => _isChecking = false);
      return;
    }
    setState(() => _isChecking = true);
    _debounce = Timer(
      const Duration(milliseconds: 400),
      () => _runCheck(current),
    );
  }

  Future<void> _runCheck(SampleIdentity identity) async {
    final mine = ++_checkSeq;
    try {
      IdentityCheck check;
      try {
        if (_offline) {
          throw const ApiException('offline', kind: ApiErrorKind.unreachable);
        }
        check = await _submit(identity, dryRun: true);
      } on ApiException catch (error) {
        if (!error.isServerUnavailable) rethrow;
        check = await _checkOnPhone(identity);
      }
      if (!mounted || mine != _checkSeq) return;
      setState(() {
        _check = check;
        _isChecking = false;
      });
    } catch (_) {
      // The check is a courtesy; the save asks the same question and refuses
      // a clash with a 409, which is shown when it happens.
      if (mounted && mine == _checkSeq) setState(() => _isChecking = false);
    }
  }

  /// The Sample ID [identity] composes, from the codes its pickers stand for.
  String? _composeFor(SampleIdentity identity) {
    final options = _options;
    return composeSampleIdent(
      place: codeOf(options, identity.placeId),
      rockType: codeOf(options, identity.rockTypeId),
      nonProd: codeOf(options, identity.nonProdId),
      sir: codeOf(options, identity.sirId),
      pit: codeOf(options, identity.pitId),
      bargingNo: identity.bargingNo,
      sequenceNo: identity.sequenceNo,
      sampleNo: identity.sampleNo,
      sackCount: identity.sackCount,
    );
  }

  /// The check the server would make, made against the phone's copy: the id
  /// these parts compose, and a sample the phone knows to hold it already.
  /// The server checks again when the save is sent.
  Future<IdentityCheck> _checkOnPhone(SampleIdentity identity) async {
    final ident = _composeFor(identity);
    final holders = ident == null || ident == _initialIdent
        ? const <OfflineSample>[]
        : await OfflinePackService.holdersOf(ident, except: widget.sampleCode);
    return IdentityCheck(
      sampleIdent: ident,
      changed: true,
      clashSampleCode: holders.isEmpty ? null : holders.first.sampleCode,
      identity: null,
    );
  }

  /// Keeps the save on the phone, to be sent when the server can be reached.
  ///
  /// A sample getting its first Sample ID is given its Lab Code here, from the
  /// shift day it was received and the next number after the day's highest
  /// (OfflinePackService.takeLabCode); the server keeps it if still free. The
  /// phone's copy is brought up to date at once -- Sample ID, Lab Code, and
  /// DITERIMA for a sample on no stage yet, as the server would -- so the
  /// next steps can go on with no signal.
  Future<void> _queue(SampleIdentity identity, AppLocalizations l10n) async {
    final code = widget.sampleCode;
    final now = DateTime.now();
    final packed =
        await OfflinePackService.find(code) ?? OfflineSample.blank(code);
    final ident = _composeFor(identity);
    final waiting = await PendingScanService.editFor(
      code,
      PendingScan.kindIdentity,
    );
    var labCode = packed.labCode;
    String? proposed;
    if (labCode == null && ident != null) {
      proposed =
          waiting?.payload?['labCode'] as String? ??
          await OfflinePackService.takeLabCode(waiting?.queuedAt ?? now);
      labCode = proposed;
    }
    final subs = _newSubs.toList();

    await PendingScanService.putEdit(
      PendingScan(
        id: '${now.microsecondsSinceEpoch}-$code-identity',
        sampleCode: code,
        stageId: '',
        stageKey: PendingScan.identityKey,
        stageName: l10n.queueSampleId,
        queuedAt: now,
        preparatorId: ref.read(sessionProvider).valueOrNull?.id,
        kind: PendingScan.kindIdentity,
        payload: {
          ...identity.toPayload(),
          'needsMc': identity.needsMc,
          if (subs.isNotEmpty) 'subs': subs,
          'labCode': ?proposed,
        },
      ),
    );

    var updated = packed.withIdentity(
      identity,
      sampleIdent: ident ?? packed.sampleIdent,
      labCode: labCode,
      addedSubs: subs,
    );
    if (updated.stageId == null && ident != null) {
      for (final stage in await StageCacheService.load()) {
        if (stage.key == 'RECEIVED') updated = updated.onStage(stage);
      }
    }
    await OfflinePackService.put(updated);
    await ref.read(pendingScansProvider.notifier).refresh();
  }

  Future<IdentityCheck> _submit(
    SampleIdentity identity, {
    required bool dryRun,
  }) {
    final submit = widget.submitIdentity;
    final subs = _newSubs.toList();
    if (submit != null) return submit(identity, dryRun: dryRun, subs: subs);
    return ApiService.instance.updateSampleIdentity(
      sampleCode: widget.sampleCode,
      identity: identity,
      subs: subs,
      dryRun: dryRun,
    );
  }

  Future<void> _pick(MasterKind kind, String title) async {
    final pick = await showMasterOptionPicker(
      context,
      kind: kind,
      title: title,
      selectedId: _picked[kind],
    );
    if (pick == null || !mounted) return;
    _picked[kind] = pick.optionId;
    _changed();
  }

  void _toggleSubControl() {
    setState(() {
      _saveError = null;
      _subControl = !_subControl;
    });
  }

  void _toggleNeedsMc() {
    _needsMc = !_needsMc;
    _changed();
  }

  /// A sub-sample that is not on the list, for this sample alone.
  Future<void> _addOwnSub() async {
    final code = await showCupertinoDialog<String>(
      context: context,
      barrierDismissible: true,
      builder: (context) => const _OwnSubDialog(),
    );
    if (code == null || code.isEmpty || !mounted) return;
    setState(() {
      _saveError = null;
      _ownSubs.add(code);
    });
  }

  Future<void> _save() async {
    final identity = _current;
    if (identity == null) return;
    final l10n = AppLocalizations.of(context)!;
    _debounce?.cancel();
    setState(() {
      _isSaving = true;
      _saveError = null;
    });
    try {
      var queued = _offline;
      if (!queued) {
        try {
          await _submit(identity, dryRun: false);
        } on ApiException catch (error) {
          if (!error.isServerUnavailable) rethrow;
          queued = true;
        }
      }
      if (queued) await _queue(identity, l10n);
      // The page underneath fetches the sample again on the way back, which
      // is also what puts the new identity in the device cache.
      if (!mounted) return;
      AppToast.show(
        context,
        queued ? l10n.savedOnPhone : l10n.sampleIdSaved,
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
    final title = _initialIdent == null ? l10n.fillSampleId : l10n.editSampleId;

    // AppModalPage in every state, so the bar never changes kind mid-life;
    // see UpdateStatusScreen for what swapping bar types costs.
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
    final options = ref.watch(masterOptionsProvider);
    final all = options.valueOrNull ?? const <MasterOption>[];
    String? code(MasterKind kind) => codeOf(all, _picked[kind]);

    final pickers = <(MasterKind, String, String)>[
      (MasterKind.place, l10n.identityPlace, l10n.pickerChoose),
      (MasterKind.rockType, l10n.identityRockType, l10n.pickerChoose),
      (MasterKind.nonProd, l10n.identityNonProd, l10n.pickerNone),
      (MasterKind.sir, l10n.identitySir, l10n.pickerChoose),
      (MasterKind.pit, l10n.identityPit, l10n.pickerChoose),
    ];

    final preview = _isValid
        ? composeSampleIdent(
            place: code(MasterKind.place),
            rockType: code(MasterKind.rockType),
            nonProd: code(MasterKind.nonProd),
            sir: code(MasterKind.sir),
            pit: code(MasterKind.pit),
            bargingNo: _barging.text,
            sequenceNo: _sequence.text,
            sampleNo: _numberOf(_NumberField.sampleNo),
            sackCount: _numberOf(_NumberField.sackCount),
          )
        : null;

    final listedSubs = _listedSubs;
    final allThere = listedSubs.every(_existingSubs.contains);

    final clash = _check?.clashSampleCode;
    // A sample identified back when an id needed a place may have the parts of
    // one and no id yet: saving it as it is is what gives it one.
    final hasChanges = _isDirty || (_initialIdent == null && preview != null);
    final canSave =
        hasChanges && _isValid && !_isChecking && clash == null && !_isSaving;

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
            InsetRow(
              title: l10n.labCodeLabel,
              trailing: Text(_initial!.labCode ?? l10n.labCodePending),
            ),
          ],
        ),
        InsetSection(
          footer: options.hasError ? l10n.identityCodesUnavailable : null,
          children: [
            for (final (kind, label, empty) in pickers)
              InsetRow(
                title: label,
                showChevron: true,
                trailing: Text(
                  code(kind) ?? (_picked[kind] == null ? empty : '…'),
                  style: AppText.body.copyWith(
                    color: _picked[kind] == null
                        ? palette.tertiaryLabel
                        : palette.label,
                    fontFamily: _picked[kind] == null
                        ? null
                        : AppText.monoFamily,
                  ),
                ),
                onTap: () => _pick(kind, label),
              ),
          ],
        ),
        InsetSection(
          footer: _numberFooter(l10n),
          children: [
            _FieldRow(
              label: l10n.identityBargingNo,
              controller: _barging,
              hasError: _bargingTooLong,
              keyboardType: TextInputType.text,
            ),
            _FieldRow(
              label: l10n.identitySequenceNo,
              controller: _sequence,
              hasError: false,
              keyboardType: TextInputType.text,
            ),
            _FieldRow(
              label: l10n.identitySampleNo,
              controller: _numbers[_NumberField.sampleNo]!,
              hasError: _numberOf(_NumberField.sampleNo) == _invalid,
            ),
            _FieldRow(
              label: l10n.identitySackCount,
              controller: _numbers[_NumberField.sackCount]!,
              hasError: _numberOf(_NumberField.sackCount) == _invalid,
            ),
          ],
        ),
        InsetSection(
          footer: l10n.subSamplesHelp,
          children: [
            Semantics(
              checked: _needsMc,
              child: InsetRow(
                title: l10n.mcCheck,
                subtitle: l10n.mcCheckHelp,
                leading: Icon(
                  _needsMc
                      ? CupertinoIcons.checkmark_square_fill
                      : CupertinoIcons.square,
                  size: 22,
                  color: _needsMc ? palette.accent : palette.tertiaryLabel,
                ),
                onTap: _toggleNeedsMc,
              ),
            ),
            if (!_isBarging && listedSubs.isNotEmpty)
              Semantics(
                checked: allThere || _subControl,
                enabled: !allThere,
                child: InsetRow(
                  title: l10n.subControl,
                  subtitle: listedSubs.join(', '),
                  subtitleMaxLines: 6,
                  leading: Icon(
                    allThere || _subControl
                        ? CupertinoIcons.checkmark_square_fill
                        : CupertinoIcons.square,
                    size: 22,
                    color: _subControl && !allThere
                        ? palette.accent
                        : palette.tertiaryLabel,
                  ),
                  onTap: allThere ? null : _toggleSubControl,
                ),
              ),
            if (_existingSubs.isNotEmpty)
              InsetRow(
                title: l10n.subSamplesThere,
                subtitle: _existingSubs.join(', '),
                subtitleMaxLines: 6,
              ),
            for (final code in _ownSubs.difference(_existingSubs.toSet()))
              _ownSubRow(l10n, code),
            InsetRow(
              title: l10n.subSamplesAdd,
              titleStyle: AppText.body.copyWith(color: palette.accent),
              leading: Icon(
                CupertinoIcons.plus_circle,
                size: 22,
                color: palette.accent,
              ),
              onTap: _addOwnSub,
            ),
          ],
        ),
        InsetSection(
          header: l10n.sampleIdPreviewTitle,
          footer: _initialIdent != null && preview != _initialIdent
              ? l10n.sampleIdWas(_initialIdent!)
              : null,
          children: [
            InsetCustomRow(
              padding: const EdgeInsets.all(AppSpacing.lg),
              child: preview == null
                  ? Text(
                      l10n.sampleIdNeedsPart,
                      style: AppText.subhead.copyWith(
                        color: palette.secondaryLabel,
                      ),
                    )
                  : FittedBox(
                      fit: BoxFit.scaleDown,
                      alignment: AlignmentDirectional.centerStart,
                      child: Text(
                        preview,
                        maxLines: 1,
                        softWrap: false,
                        style: AppText.headline.copyWith(
                          color: clash == null
                              ? palette.label
                              : palette.danger.foreground,
                          fontFamily: AppText.monoFamily,
                        ),
                      ),
                    ),
            ),
          ],
        ),
        if (_isChecking)
          ToneBanner(
            dense: true,
            icon: CupertinoIcons.hourglass,
            tone: palette.neutral,
            title: l10n.sampleIdChecking,
          )
        else if (!hasChanges)
          ToneBanner(
            dense: true,
            icon: CupertinoIcons.info_circle,
            tone: palette.neutral,
            title: l10n.sampleIdUnchanged,
          ),
        if (clash != null) ...[
          ToneBanner(
            icon: CupertinoIcons.exclamationmark_triangle_fill,
            tone: palette.danger,
            title: l10n.sampleIdClash(clash),
          ),
          const SizedBox(height: AppSpacing.lg),
        ],
        if (_saveError != null) ...[
          ToneBanner(
            icon: CupertinoIcons.exclamationmark_circle,
            tone: palette.danger,
            title: _saveError!,
          ),
          const SizedBox(height: AppSpacing.lg),
        ],
        AppButton(
          label: l10n.sampleIdSave,
          icon: CupertinoIcons.checkmark_alt,
          isBusy: _isSaving,
          onPressed: canSave ? _save : null,
        ),
      ],
    );
  }

  Widget _ownSubRow(AppLocalizations l10n, String code) {
    final palette = context.palette;
    return InsetRow(
      title: code,
      titleStyle: AppText.body.copyWith(
        color: palette.label,
        fontFamily: AppText.monoFamily,
      ),
      trailing: Semantics(
        button: true,
        label: l10n.subSamplesRemove(code),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () => setState(() => _ownSubs.remove(code)),
          child: Icon(
            CupertinoIcons.xmark_circle_fill,
            size: 22,
            color: palette.tertiaryLabel,
          ),
        ),
      ),
    );
  }

  String? _numberFooter(AppLocalizations l10n) {
    if (_bargingTooLong) return l10n.bargingTooLong;
    for (final field in _NumberField.values) {
      if (_numberOf(field) == _invalid) return l10n.numberOutOfRange(field.max);
    }
    return null;
  }
}

/// Asks for the code of a sub-sample that is not on the list. Pops it written
/// as the server writes one, or null when the preparator backs out.
class _OwnSubDialog extends StatefulWidget {
  const _OwnSubDialog();

  @override
  State<_OwnSubDialog> createState() => _OwnSubDialogState();
}

class _OwnSubDialogState extends State<_OwnSubDialog> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() => Navigator.of(context).pop(
    _controller.text.trim().toUpperCase().replaceAll(RegExp(r'\s+'), ' '),
  );

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final palette = context.palette;
    return CupertinoAlertDialog(
      title: Text(l10n.subSamplesAdd),
      content: Padding(
        padding: const EdgeInsets.only(top: AppSpacing.md),
        child: CupertinoTextField(
          controller: _controller,
          autofocus: true,
          autocorrect: false,
          enableSuggestions: false,
          textCapitalization: TextCapitalization.characters,
          textInputAction: TextInputAction.done,
          maxLength: 32,
          // A sub-sample is written in brackets after its sample's id, so
          // its code holds none.
          inputFormatters: [FilteringTextInputFormatter.deny(RegExp('[()]'))],
          onSubmitted: (_) => _submit(),
          placeholder: l10n.subSamplesAddHint,
          style: AppText.body.copyWith(
            color: palette.label,
            fontFamily: AppText.monoFamily,
          ),
        ),
      ),
      actions: [
        CupertinoDialogAction(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.cancel),
        ),
        CupertinoDialogAction(
          isDefaultAction: true,
          onPressed: _submit,
          child: Text(l10n.subSamplesAddConfirm),
        ),
      ],
    );
  }
}

/// A label on the left and the box it names on the right, inside the card.
class _FieldRow extends StatelessWidget {
  const _FieldRow({
    required this.label,
    required this.controller,
    required this.hasError,
    this.keyboardType = TextInputType.number,
  });

  final String label;
  final TextEditingController controller;
  final bool hasError;
  final TextInputType keyboardType;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final isNumber = keyboardType == TextInputType.number;
    return InsetCustomRow(
      child: Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: AppText.body.copyWith(
                color: hasError ? palette.danger.foreground : palette.label,
              ),
            ),
          ),
          const SizedBox(width: AppSpacing.md),
          SizedBox(
            width: 140,
            child: CupertinoTextField.borderless(
              controller: controller,
              keyboardType: keyboardType,
              textAlign: TextAlign.end,
              textCapitalization: TextCapitalization.characters,
              autocorrect: false,
              maxLength: isNumber ? 6 : 32,
              maxLengthEnforcement: MaxLengthEnforcement.enforced,
              inputFormatters: isNumber
                  ? [FilteringTextInputFormatter.digitsOnly]
                  : null,
              placeholder: '—',
              placeholderStyle: AppText.body.copyWith(
                color: palette.tertiaryLabel,
              ),
              style: AppText.body.copyWith(
                color: hasError ? palette.danger.foreground : palette.label,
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
