/// Builds the Sample ID the lab writes on the sheet, e.g.
///
///     MOL LIM TP 3/A4/42/919.3/12
///
/// A line-for-line port of `composeSampleIdent` on the server
/// (web/src/modules/lab/lib/samples/sample-ident.ts), so the identity form can
/// show what will be saved while it is being filled in. The server composes it
/// again on save and its answer is the one stored; the two are kept to the same
/// rule by test/sample_ident_test.dart, which mirrors the server's cases.
///
/// The leading group -- place, ore class, non-production code, sir -- is
/// written with spaces; everything from the pit onwards with "/". Any one of
/// the place, ore class, non-production code, sir or pit is enough; any other
/// part that is not known is left out.
String? composeSampleIdent({
  String? place,
  String? rockType,
  String? nonProd,
  String? sir,
  String? pit,
  String? bargingNo,
  String? sequenceNo,
  int? sampleNo,
  int? sackCount,
}) {
  final placeText = _text(place);
  final rockTypeText = _text(rockType);
  final nonProdText = _text(nonProd);
  final sirText = _text(sir);
  final pitText = _text(pit);
  final group = [
    placeText,
    rockTypeText,
    nonProdText,
    sirText,
  ].whereType<String>().join(' ');
  if (group.isEmpty && pitText == null) return null;

  // Free text on the form, so this and the sample number could carry a
  // separator of their own. No space, slash or bracket survives into the id.
  final barging = _text(bargingNo)
      ?.replaceFirst(RegExp(r'^B\.?', caseSensitive: false), '')
      .replaceAll(RegExp(r'[\s/]+'), '');
  final bargingText = (barging == null || barging.isEmpty) ? null : barging;

  final sequence = _text(sequenceNo)?.replaceAll(RegExp(r'[\s/()]+'), '');
  final sequenceText = (sequence == null || sequence.isEmpty) ? null : sequence;

  // 0 is a real number here; only null drops out.
  final running = sequenceText != null && sampleNo != null
      ? '$sequenceText.$sampleNo'
      : (sequenceText ?? sampleNo?.toString());

  // The sir, the pit and the barging run are written as their codes alone, as
  // the server writes them now; ids stored before keep their old "S"/"P"/"B".
  final tail = [
    pitText,
    bargingText,
    running,
    sackCount?.toString(),
  ].whereType<String>();

  return [if (group.isNotEmpty) group, ...tail].join('/');
}

String? _text(String? value) {
  final trimmed = value?.trim();
  return (trimmed == null || trimmed.isEmpty) ? null : trimmed.toUpperCase();
}
