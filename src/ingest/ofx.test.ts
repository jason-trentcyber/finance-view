import { describe, expect, it } from "vitest";
import { OfxError, parseOfx } from "./ofx";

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
