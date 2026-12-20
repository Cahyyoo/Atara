import 'dart:async';

import 'package:atara/services/offline_pack_service.dart';

/// Every test starts with the offline pack held in memory only: no folder to
/// read it from, so screens that look a sample up offline do not wait on real
/// file I/O, which a widget test's fake clock never lets finish. A test of the
/// pack itself points [OfflinePackService.directory] at a temporary folder.
Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  OfflinePackService.directory =
      () async => throw UnsupportedError('no folder in tests');
  await testMain();
}
