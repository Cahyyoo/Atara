import 'package:atara/services/lab_code.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('shiftDayOf', () {
    test('a shift day starts at 07:00 WITA', () {
      // 07:00 WITA is 23:00 UTC the day before.
      expect(shiftDayOf(DateTime.utc(2026, 12, 17, 23)), '20261218');
      expect(shiftDayOf(DateTime.utc(2026, 12, 17, 22, 59)), '20261217');
    });

    test('the small hours belong to the day before', () {
      // 03:00 WITA on the 19th.
      expect(shiftDayOf(DateTime.utc(2026, 12, 18, 19)), '20261218');
    });
  });

  test('formatLabCode pads the number to three digits', () {
    expect(formatLabCode('20261218', 7), 'SPR.QLAB.20261218.007');
    expect(formatLabCode('20261218', 1234), 'SPR.QLAB.20261218.1234');
  });
}
