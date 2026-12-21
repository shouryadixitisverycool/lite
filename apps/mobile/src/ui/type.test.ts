import { describe, expect, it } from "vitest";
import { fonts, roles, withFace } from "./type";

describe("withFace", () => {
  it("gives unstyled text the regular face", () => {
    expect(withFace({ fontSize: 16 })).toEqual({
      fontSize: 16,
      fontFamily: fonts.regular,
    });
  });

  it("turns a heavy weight into the SemiBold face and drops the weight", () => {
    for (const fontWeight of ["600", "700", "800", "bold", 600] as const) {
      expect(withFace({ ...roles.body, fontWeight })).toEqual({
        fontSize: 16,
        fontFamily: fonts.semiBold,
      });
    }
  });

  it("keeps a SemiBold role unless a lighter weight asks for Regular", () => {
    expect(withFace(roles.title).fontFamily).toBe(fonts.semiBold);
    expect(withFace({ ...roles.value, fontWeight: "400" }).fontFamily).toBe(
      fonts.regular,
    );
    expect(withFace({ ...roles.value, fontWeight: "normal" }).fontFamily).toBe(
      fonts.regular,
    );
  });

  it("leaves the condensed face alone", () => {
    expect(withFace({ ...roles.readout, fontWeight: "600" })).toEqual(
      roles.readout,
    );
  });
});
