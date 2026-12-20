import 'package:flutter/cupertino.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../l10n/app_localizations.dart';
import '../providers/pending_scans_provider.dart';
import '../services/lab_code_notice_service.dart';
import '../theme/app_theme.dart';
import 'ios/ios_button.dart';
import 'status_view.dart';

/// Lab Codes the phone gave with no signal that the server had to change,
/// each until the preparator says they have seen it.
class LabCodeNotices extends ConsumerWidget {
  const LabCodeNotices({super.key, this.padding = EdgeInsets.zero});

  final EdgeInsets padding;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final notices = ref.watch(labCodeNoticesProvider).valueOrNull ?? const [];
    if (notices.isEmpty) return const SizedBox.shrink();
    final l10n = AppLocalizations.of(context)!;
    final palette = context.palette;

    return Padding(
      padding: padding,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final notice in notices)
            Padding(
              padding: const EdgeInsets.only(bottom: AppSpacing.md),
              child: ToneBanner(
                icon: CupertinoIcons.exclamationmark_triangle_fill,
                tone: palette.warning,
                title: l10n.labCodeChangedTitle,
                message: l10n.labCodeChangedBody(
                  notice.sampleCode,
                  notice.given,
                  notice.kept,
                ),
                detail: AppButton(
                  label: l10n.labCodeChangedDismiss,
                  style: AppButtonStyle.tinted,
                  onPressed: () async {
                    await LabCodeNoticeService.dismiss(notice.sampleCode);
                    ref.invalidate(labCodeNoticesProvider);
                  },
                ),
              ),
            ),
        ],
      ),
    );
  }
}
