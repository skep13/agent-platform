const OSC_BODY = "[^\\u0007\\u001b\\u009c\\n]*(?:\\u0007|\\u001b\\\\|\\u009c)?";
const STRING_BODY = "[^\\u001b\\u009c\\n]*(?:\\u001b\\\\|\\u009c)?";
const CSI_BODY = "[0-?]*[ -/]*[@-~]?";

const ESCAPE_SEQUENCE = new RegExp(
  [
    `\\u001b\\]${OSC_BODY}`,
    `\\u009d${OSC_BODY}`,
    `\\u001b[PX^_]${STRING_BODY}`,
    `[\\u0090\\u0098\\u009e\\u009f]${STRING_BODY}`,
    `\\u001b\\[${CSI_BODY}`,
    `\\u009b${CSI_BODY}`,
    "\\u001b[ -/]*[0-~]?",
  ].join("|"),
  "g",
);

const CONTROL_CHARACTER = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const BIDI_CONTROL = /[؜‎‏‪-‮⁦-⁩]/g;

export const printable = (text: string): string =>
  text.replace(ESCAPE_SEQUENCE, "").replace(CONTROL_CHARACTER, "").replace(BIDI_CONTROL, "");
