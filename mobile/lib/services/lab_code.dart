/// Lab Codes as the server writes them, for a phone that has to give one with
/// no signal: `SPR.QLAB.<shift day>.<n>`, e.g. `SPR.QLAB.20261218.007`.
///
/// A port of `formatLabCode` (web/src/modules/lab/lib/samples/lab-code.ts) and
/// `getShiftDate` (web/src/modules/lab/lib/stages/shift-date.ts). The server
/// keeps the phone's code when the number is still free, and gives the next
/// free one of that day otherwise.
library;

/// Fixed prefix of every Lab Code.
const labCodePrefix = 'SPR.QLAB';

/// WITA, where the lab is: UTC+8.
const _witaOffset = Duration(hours: 8);

/// A shift day starts at 07:00 WITA; the hours before belong to the day before.
const _shiftStartHour = 7;

/// The shift day [at] falls in, as `yyyyMMdd`.
String shiftDayOf(DateTime at) {
  final shifted = at.toUtc().add(_witaOffset).subtract(
    const Duration(hours: _shiftStartHour),
  );
  final month = shifted.month.toString().padLeft(2, '0');
  final day = shifted.day.toString().padLeft(2, '0');
  return '${shifted.year}$month$day';
}

/// The code for number [sequence] of shift day [day] (`yyyyMMdd`).
String formatLabCode(String day, int sequence) =>
    '$labCodePrefix.$day.${sequence.toString().padLeft(3, '0')}';
