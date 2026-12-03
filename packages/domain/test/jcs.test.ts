import { describe, expect, it } from "vitest";
import { canonicalize } from "../src/jcs.ts";

describe("RFC 8785 JCS", () => {
  // Characters are built from code points so that no escape sequence can be altered by tooling.
  const ch = (...codes: number[]) => String.fromCharCode(...codes);
  const BS = ch(0x5c);
  const QUOTE = ch(0x22);

  it("matches the RFC 8785 section 3.2.2 example", () => {
    const input = {
      // biome-ignore lint/correctness/noPrecisionLoss: RFC 8785 test input is intentionally beyond float precision
      numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 0.000000000000000000000000001],
      string: `${ch(0x20ac)}$${ch(0x0f, 0x0a)}A'B${ch(0x22, 0x5c, 0x5c, 0x22)}/`,
      literals: [null, true, false],
    };
    const expectedString = `${ch(0x20ac)}$${BS}u000f${BS}nA'B${BS}${QUOTE}${BS}${BS}${BS}${BS}${BS}${QUOTE}/`;
    expect(canonicalize(input)).toBe(
      `{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"${expectedString}"}`,
    );
  });

  it("sorts keys by UTF-16 code units (RFC 8785 section 3.2.3)", () => {
    const euro = ch(0x20ac);
    const cr = ch(0x0d);
    const dalet = ch(0xfb33);
    const emoji = ch(0xd83d, 0xde00);
    const control = ch(0x80);
    const oUmlaut = ch(0xf6);
    const input = {
      [euro]: "Euro Sign",
      [cr]: "Carriage Return",
      [dalet]: "Hebrew Letter Dalet With Dagesh",
      "1": "One",
      [emoji]: "Emoji: Grinning Face",
      [control]: "Control",
      [oUmlaut]: "Latin Small Letter O With Diaeresis",
    };
    // Object.keys() lists integer-like keys first, so assert on the canonical text itself.
    expect(canonicalize(input)).toBe(
      `{"${BS}r":"Carriage Return","1":"One","${control}":"Control","${oUmlaut}":"Latin Small Letter O With Diaeresis","${euro}":"Euro Sign","${emoji}":"Emoji: Grinning Face","${dalet}":"Hebrew Letter Dalet With Dagesh"}`,
    );
  });

  it("serializes IEEE-754 numbers as RFC 8785 Appendix B requires", () => {
    const f = (hex: string) =>
      new DataView(Uint8Array.from(Buffer.from(hex, "hex")).buffer).getFloat64(0);
    const cases: [string, string][] = [
      ["0000000000000000", "0"],
      ["8000000000000000", "0"],
      ["0000000000000001", "5e-324"],
      ["7fefffffffffffff", "1.7976931348623157e+308"],
      ["4340000000000000", "9007199254740992"],
      ["4430000000000000", "295147905179352830000"],
      ["44b52d02c7e14af6", "1e+23"],
      ["3eb0c6f7a0b5ed8d", "0.000001"],
      ["3eb0c6f7a0b5ed8c", "9.999999999999997e-7"],
    ];
    for (const [hex, expected] of cases) expect(canonicalize(f(hex))).toBe(expected);
  });

  it("rejects values that are not I-JSON", () => {
    expect(() => canonicalize(Number.NaN)).toThrow();
    expect(() => canonicalize(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => canonicalize({ a: undefined })).toThrow();
    expect(() => canonicalize({ a: 1n })).toThrow();
    expect(() => canonicalize(new Date(0))).toThrow();
    expect(() => canonicalize(ch(0xd800))).toThrow(/lone surrogate/);
    expect(() => canonicalize({ [ch(0xdc00)]: 1 })).toThrow(/lone surrogate/);
  });

  it("is independent of insertion order and nests deterministically", () => {
    expect(canonicalize({ b: [{ z: 1, a: 2 }], a: null })).toBe('{"a":null,"b":[{"a":2,"z":1}]}');
  });
});
