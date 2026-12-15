import 'package:flutter_test/flutter_test.dart';

import 'package:atara/models/master_option.dart';
import 'package:atara/providers/master_options_provider.dart';

/// Sub Control makes every sub-sample on the list, but -20 for a CS or TP
/// sample, which is not sieved at -20.
void main() {
  MasterOption sub(String code, {int order = 0, bool active = true}) =>
      MasterOption(
        id: code,
        kind: MasterKind.sub,
        code: code,
        sortOrder: order,
        isActive: active,
      );

  final list = [
    sub('-20', order: 1),
    sub('-10', order: 2),
    sub('200', order: 3),
    sub('REP', order: 4, active: false),
  ];

  test('leaves -20 out for CS and TP', () {
    expect(subControlCodes(list, 'CS'), ['-10', '200']);
    expect(subControlCodes(list, 'TP'), ['-10', '200']);
  });

  test('keeps -20 for any other code, or none yet', () {
    expect(subControlCodes(list, 'LIM'), ['-20', '-10', '200']);
    expect(subControlCodes(list, null), ['-20', '-10', '200']);
  });

  test('never offers a retired code', () {
    expect(subControlCodes(list, null), isNot(contains('REP')));
  });
}
