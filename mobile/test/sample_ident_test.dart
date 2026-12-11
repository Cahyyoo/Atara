import 'package:flutter_test/flutter_test.dart';

import 'package:atara/services/sample_ident.dart';

/// The same cases as the server's own test of this rule
/// (web/src/modules/lab/lib/samples/__tests__/sample-ident.test.ts). The form
/// previews with this copy and the server saves with its own, so a case that
/// passes there and fails here is a preview that lies.
void main() {
  String? complete({
    String? place = 'MOL',
    String? rockType = 'LIM',
    String? nonProd,
    String? sir = '3',
    String? pit = 'A4',
    String? bargingNo = '42',
    String? sequenceNo = '919',
    int? sampleNo = 3,
    int? sackCount = 12,
  }) {
    return composeSampleIdent(
      place: place,
      rockType: rockType,
      nonProd: nonProd,
      sir: sir,
      pit: pit,
      bargingNo: bargingNo,
      sequenceNo: sequenceNo,
      sampleNo: sampleNo,
      sackCount: sackCount,
    );
  }

  test('builds the shape the lab writes on the sheet', () {
    expect(complete(nonProd: 'TP'), 'MOL LIM TP 3/A4/42/919.3/12');
  });

  test('drops the non-production segment on an ordinary sample', () {
    expect(complete(), 'MOL LIM 3/A4/42/919.3/12');
    expect(complete(nonProd: '   '), 'MOL LIM 3/A4/42/919.3/12');
  });

  test('accepts the barging run with or without a B in front, and writes it without', () {
    for (final written in ['B.42', 'B42', '42', 'b.42']) {
      expect(
        complete(bargingNo: written),
        'MOL LIM 3/A4/42/919.3/12',
        reason: written,
      );
    }
  });

  test('keeps a separator typed inside the barging run out of the id', () {
    for (final written in ['B 42', 'B/42', '4 2', '4/2']) {
      expect(
        complete(bargingNo: written),
        'MOL LIM 3/A4/42/919.3/12',
        reason: written,
      );
    }
  });

  test('upper-cases and trims what was typed', () {
    expect(
      complete(place: ' mol ', rockType: 'lim', pit: 'a4'),
      'MOL LIM 3/A4/42/919.3/12',
    );
  });

  test('keeps a zero, which is a real number here', () {
    expect(complete(sackCount: 0), 'MOL LIM 3/A4/42/919.3/0');
    expect(composeSampleIdent(place: 'MOL', sackCount: 0), 'MOL/0');
  });

  test('leaves out whichever part is missing and closes up around it', () {
    expect(complete(rockType: null), 'MOL 3/A4/42/919.3/12');
    expect(complete(sir: null), 'MOL LIM/A4/42/919.3/12');
    expect(complete(pit: null), 'MOL LIM 3/42/919.3/12');
    expect(complete(bargingNo: null), 'MOL LIM 3/A4/919.3/12');
    expect(complete(sackCount: null), 'MOL LIM 3/A4/42/919.3');
    expect(complete(pit: '  '), 'MOL LIM 3/42/919.3/12');
  });

  test('does without a place, so long as one of the other four is known', () {
    expect(complete(place: null), 'LIM 3/A4/42/919.3/12');
    expect(composeSampleIdent(rockType: 'lim', sequenceNo: '919'), 'LIM/919');
    expect(composeSampleIdent(nonProd: 'BG', sequenceNo: '919'), 'BG/919');
    expect(composeSampleIdent(sir: '3', sequenceNo: '919'), '3/919');
    expect(composeSampleIdent(pit: 'A4', sequenceNo: '919'), 'A4/919');
    expect(composeSampleIdent(place: '  ', pit: 'A4'), 'A4');
  });

  test('composes nothing without any of the five', () {
    expect(
      complete(place: null, rockType: ' ', sir: '', pit: null),
      isNull,
    );
    expect(composeSampleIdent(), isNull);
  });

  test('takes a sample number written as text, without what separates parts', () {
    expect(complete(sequenceNo: 'a12-b'), 'MOL LIM 3/A4/42/A12-B.3/12');
    expect(
      complete(sequenceNo: ' a 1/2 (x) ', sampleNo: null),
      'MOL LIM 3/A4/42/A12X/12',
    );
    for (final blank in ['', '  ', '/', '()']) {
      expect(complete(sequenceNo: blank), 'MOL LIM 3/A4/42/3/12', reason: blank);
    }
  });

  test('gives a sample known only by its place an id all the same', () {
    expect(composeSampleIdent(place: 'MOL'), 'MOL');
  });

  test(
    'writes whichever running number is known, and joins them when both are',
    () {
      expect(composeSampleIdent(place: 'MOL', sequenceNo: '919'), 'MOL/919');
      expect(composeSampleIdent(place: 'MOL', sampleNo: 3), 'MOL/3');
      expect(
        composeSampleIdent(place: 'MOL', sequenceNo: '919', sampleNo: 3),
        'MOL/919.3',
      );
    },
  );
}
