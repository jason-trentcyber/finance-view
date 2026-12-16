import { describe, expect, it } from "vitest";
import { decodeOfx, OfxError, parseOfx } from "./ofx";

// Everything here is invented: the institution, the account number and every transaction.
const tx = (fitId: string, posted: string, amount: string, name: string, memo?: string) =>
  `          <STMTTRN>
            <TRNTYPE>${amount.startsWith("-") ? "DEBIT" : "CREDIT"}
            <DTPOSTED>${posted}
            <TRNAMT>${amount}
            <FITID>${fitId}
            <NAME>${name}
${memo === undefined ? "" : `            <MEMO>${memo}\n`}          </STMTTRN>`;

const file = (transactions: string[], extra = "") => `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX>
  <SIGNONMSGSRSV1>
    <SONRS>
      <STATUS>
        <CODE>0
        <SEVERITY>INFO
      </STATUS>
      <DTSERVER>20260630120000.000
      <FI>
        <ORG>Harbor Bank (invented)
      </FI>
    </SONRS>
  </SIGNONMSGSRSV1>
  <BANKMSGSRSV1>
    <STMTTRNRS>
      <STMTRS>
        <CURDEF>USD
        <BANKACCTFROM>
          <BANKID>000000000
          <ACCTID>000111-S0009
          <ACCTTYPE>CHECKING
        </BANKACCTFROM>
        <BANKTRANLIST>
          <DTSTART>20260401
          <DTEND>20260630
${transactions.join("\n")}
        </BANKTRANLIST>
      </STMTRS>${extra}
    </STMTTRNRS>
  </BANKMSGSRSV1>
</OFX>
`;

const RENT = tx("20260502:77", "20260502", "-700.00", "INVENTED LANDLORD TYPE: WEB PMTS", "Withdrawal ACH INVENTED LANDLORD TYPE: WEB PMTS ID: 9000000001 C");
const GROCER = tx("20260410:12", "20260410.120000[-5:CDT]", "-78.52", "#000000000001 HARBOR GROCER &amp;", "Withdrawal POS #000000000001 HARBOR GROCER &amp; DELI 12 MAIN ST");
const PAY = tx("20260420:3", "20260420", "2305.43", "ACH INVENTED EMPLOYER TYPE: DIR D");

describe("reading an OFX file", () => {
  it("takes the bank's id, date, signed amount and fuller text for each transaction", () => {
    const s = parseOfx(file([RENT, GROCER, PAY]));
    expect(s.accountNumber).toBe("000111-S0009");
    expect(s.transactions).toEqual([
      { fitId: "20260502:77", postedOn: "2026-05-02", amountCents: -700_00, description: "Withdrawal ACH INVENTED LANDLORD TYPE: WEB PMTS ID: 9000000001 C" },
      { fitId: "20260410:12", postedOn: "2026-04-10", amountCents: -78_52, description: "Withdrawal POS #000000000001 HARBOR GROCER & DELI 12 MAIN ST" },
      // No memo: the name is all there is.
      { fitId: "20260420:3", postedOn: "2026-04-20", amountCents: 2305_43, description: "ACH INVENTED EMPLOYER TYPE: DIR D" },
    ]);
  });

  it("reads the same from a file with closing tags on every field", () => {
    const xml = file([RENT, PAY]).replace(/^(\s*<([A-Z]+)>)([^<\n]+)$/gm, "$1$3</$2>");
    expect(xml).toContain("<TRNAMT>-700.00</TRNAMT>");
    expect(parseOfx(xml).transactions).toEqual(parseOfx(file([RENT, PAY])).transactions);
  });

  it("keeps a fee that carries the id of the purchase it was charged on, under the same ids whichever comes first", () => {
    const purchase = tx("2026051100042", "20260511", "-120.00", "INVENTED HOTEL LISBON");
    const fee = tx("2026051100042", "20260511", "-3.60", "FOREIGN TRANSACTION FEE");
    const read = parseOfx(file([purchase, fee, PAY])).transactions;
    expect(read).toEqual([
      { fitId: "2026051100042~-12000", postedOn: "2026-05-11", amountCents: -120_00, description: "INVENTED HOTEL LISBON" },
      { fitId: "2026051100042~-360", postedOn: "2026-05-11", amountCents: -3_60, description: "FOREIGN TRANSACTION FEE" },
      // An id used once stays as the bank wrote it.
      { fitId: "20260420:3", postedOn: "2026-04-20", amountCents: 2305_43, description: "ACH INVENTED EMPLOYER TYPE: DIR D" },
    ]);
    const key = (ts: typeof read) => ts.map((t) => `${t.fitId} ${t.amountCents}`).sort();
    expect(key(parseOfx(file([fee, PAY, purchase])).transactions)).toEqual(key(read));
    // Same id and same amount is still a repeated row, not a second payment.
    expect(() => parseOfx(file([purchase, fee, purchase]))).toThrow("Transaction 3 in the file repeats the id");
  });

  it("stops at anything it cannot read instead of importing part of a statement", () => {
    const bad: [string, string][] = [
      ["not a statement at all", "This is not an OFX file."],
      [file([]), "no transactions"],
      [file([RENT, RENT]), "Transaction 2 in the file repeats the id"],
      [file([RENT, tx("x1", "20260503", "-1.005", "A")]), "Transaction 2 in the file has an amount that cannot be read."],
      [file([tx("x1", "20260503", "12,00", "A")]), "amount that cannot be read"],
      [file([tx("x1", "20261340", "-1.00", "A")]), "date that cannot be read"],
      [file([tx("x1", "2026", "-1.00", "A")]), "date that cannot be read"],
      [file([RENT.replace(/\s*<FITID>.*\n/, "\n")]), "has no id"],
      [file([RENT.replace(/\s*<TRNAMT>.*\n/, "\n")]), "has no amount"],
      [file([RENT], "\n      <CCSTMTRS>\n      </CCSTMTRS>"), "more than one account"],
    ];
    for (const [text, message] of bad) expect(() => parseOfx(text), message).toThrow(message);
    for (const [text] of bad) expect(() => parseOfx(text)).toThrow(OfxError);
    // What is thrown never repeats the file's text: its amounts and descriptions stay out of logs.
    try {
      parseOfx(file([RENT, tx("x1", "20260503", "-1.005", "SECRET PAYEE")]));
    } catch (error) {
      expect((error as Error).message).not.toMatch(/SECRET|1\.005|700/);
    }
  });
});

describe("reading a file in the encoding it declares", () => {
  // Files are built as bytes: text parts are ASCII or UTF-8 as written, number arrays are raw bytes.
  const bytes = (...parts: (string | number[] | Uint8Array)[]) => Uint8Array.from(Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "utf8") : Buffer.from(p)))));
  const ofx1 = (header: string, memo: (string | number[])[]) => {
    const [before, after] = file([tx("x1", "20260503", "-4.50", "CAF", "@MEMO@")]).replace("VERSION:102\n", `VERSION:102\n${header}`).split("@MEMO@");
    return bytes(before!, ...memo, after!);
  };
  const ofx2 = (declaration: string, memo: (string | number[])[]) => {
    const body = file([tx("x1", "20260503", "-4.50", "CAF", "@MEMO@")]).replace(/^[\s\S]*?(?=<OFX>)/, "");
    const [before, after] = `${declaration}\n<?OFX OFXHEADER="200" VERSION="220" SECURITY="NONE" OLDFILEUID="NONE" NEWFILEUID="NONE"?>\n${body}`
      .replace(/^(\s*<([A-Z]+)>)([^<\n]+)$/gm, "$1$3</$2>")
      .split("@MEMO@");
    return bytes(before!, ...memo, after!);
  };
  const memo = (b: Uint8Array) => parseOfx(decodeOfx(b)).transactions[0]!.description;

  it("reads an OFX 2 file declaring UTF-8 as UTF-8, not latin1", () => {
    const file2 = ofx2('<?xml version="1.0" encoding="UTF-8" standalone="no"?>', ["CAFÉ MÜNCHEN"]);
    expect(file2).toContain(0xc3);
    expect(memo(file2)).toBe("CAFÉ MÜNCHEN");
    expect(memo(file2)).not.toBe("CAFÃ‰ MÃœNCHEN");
  });

  it("reads an OFX 1 file declaring CHARSET:1252 as Windows-1252, not UTF-8", () => {
    const file1 = ofx1("ENCODING:USASCII\nCHARSET:1252\n", ["CAF", [0xe9]]);
    expect(memo(file1)).toBe("CAFé");
    expect(memo(file1)).not.toContain("�");
    // A byte only 1252 has a character for.
    expect(memo(ofx1("ENCODING:USASCII\nCHARSET:1252\n", ["EUR", [0x80]]))).toBe("EUR€");
  });

  it("reads a file that declares nothing as UTF-8 when it is valid UTF-8, and as Windows-1252 otherwise", () => {
    const cases: [string, Uint8Array, string][] = [
      ["OFX 1, valid UTF-8", ofx1("", ["CAF", [0xc3, 0xa9]]), "CAFé"],
      ["OFX 1, a lone 0xE9", ofx1("", ["CAF", [0xe9]]), "CAFé"],
      ["OFX 2 without encoding=, valid UTF-8", ofx2('<?xml version="1.0"?>', ["CAF", [0xc3, 0xa9]]), "CAFé"],
      ["OFX 2 without encoding=, a lone 0xE9", ofx2('<?xml version="1.0"?>', ["CAF", [0xe9]]), "CAFé"],
      ["OFX 1 declaring only ASCII, a lone 0xE9", ofx1("ENCODING:USASCII\nCHARSET:NONE\n", ["CAF", [0xe9]]), "CAFé"],
      ["OFX 1 declaring only ASCII, valid UTF-8", ofx1("ENCODING:USASCII\nCHARSET:NONE\n", ["CAF", [0xc3, 0xa9]]), "CAFé"],
    ];
    for (const [what, b, expected] of cases) expect(memo(b), what).toBe(expected);
  });

  it("reads ISO-8859-1 and a UTF-8 byte order mark as declared", () => {
    expect(memo(ofx1("ENCODING:USASCII\nCHARSET:ISO-8859-1\n", ["CAF", [0xe9]]))).toBe("CAFé");
    expect(memo(ofx2('<?xml version="1.0" encoding="windows-1252"?>', ["CAF", [0xe9]]))).toBe("CAFé");
    expect(memo(bytes([0xef, 0xbb, 0xbf], ofx2('<?xml version="1.0" encoding="utf-8"?>', ["CAFÉ"])))).toBe("CAFÉ");
  });

  it("refuses an encoding it does not know, or a file that is not what it declares, instead of guessing", () => {
    const bad: [Uint8Array, string][] = [
      [ofx1("ENCODING:USASCII\nCHARSET:932\n", ["CAF"]), 'declares the character set "932"'],
      [ofx1("ENCODING:UNICODE\nCHARSET:NONE\n", ["CAF"]), 'declares the encoding "UNICODE"'],
      [ofx2('<?xml version="1.0" encoding="Shift_JIS"?>', ["CAF"]), 'declares the encoding "SHIFT_JIS"'],
      [ofx2('<?xml version="1.0" encoding="UTF-8"?>', ["CAF", [0xe9]]), "declares UTF-8 but is not valid UTF-8"],
      [ofx1("ENCODING:UTF-8\nCHARSET:NONE\n", ["CAF", [0xe9]]), "declares UTF-8 but is not valid UTF-8"],
      [Uint8Array.from([0xff, 0xfe, 0x3c, 0x00]), "UTF-16"],
    ];
    for (const [b, message] of bad) {
      expect(() => decodeOfx(b), message).toThrow(message);
      expect(() => decodeOfx(b)).toThrow(OfxError);
    }
  });

  it("leaves amounts, dates and ids as they are", () => {
    const plain = file([RENT, GROCER, PAY]);
    expect(parseOfx(decodeOfx(Buffer.from(plain, "ascii")))).toEqual(parseOfx(plain));
    expect(parseOfx(decodeOfx(ofx1("ENCODING:USASCII\nCHARSET:1252\n", ["CAF", [0xe9]]))).transactions[0]).toEqual({
      fitId: "x1",
      postedOn: "2026-05-03",
      amountCents: -4_50,
      description: "CAFé",
    });
  });
});
