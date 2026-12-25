import { describe, expect, it } from 'vitest';
import { mergeLots, parseHoldingsCsv, parseOptionSymbol, type ParseIssue } from '../../apps/server/src/domains/invest/portfolio/csv.js';

const errors = (issues: ParseIssue[]) => issues.filter((i) => i.level === 'error');
const warns = (issues: ParseIssue[]) => issues.filter((i) => i.level === 'warn');
const by = <T extends { symbol: string }>(rows: T[], symbol: string) => {
  const r = rows.find((x) => x.symbol === symbol);
  if (!r) throw new Error(`no holding ${symbol}`);
  return r;
};

const fidelity = [
  'Account Number,Account Name,Symbol,Description,Quantity,Last Price,Current Value,Cost Basis Total,Average Cost Basis,Type',
  'Z12345678,Individual,AAPL,APPLE INC,10,$180.50,"$1,805.00","$1,500.00",$150.00,Margin',
  'Z12345678,Individual,NVDA,NVIDIA CORP,4,--,"$3,600.00",--,$800.00,Margin',
  'Z12345678,Individual,SPAXX**,FIDELITY GOVERNMENT MONEY MARKET,"1,234.56",$1.00,"$1,234.56",--,--,Cash',
  '',
  '"The data and information in this spreadsheet is not intended to be used as the primary basis for investment decisions."',
  '"Date downloaded 10/23/2026"',
].join('\n');

const schwab = [
  '"Positions for account Individual ...123 as of 10:00 AM ET, 2026/10/22"',
  '',
  '"Symbol","Description","Quantity","Price","Market Value","Cost Basis"',
  '"MSFT","MICROSOFT CORP","20","$410.00","$8,200.00","$5,000.00"',
  '"AAPL 11/20/2026 150.00 C","AAPL NOV 20 2026 150 CALL","2","$3.50","$700.00","$500.00"',
  '"Account Total","","","","$8,900.00","$5,500.00"',
].join('\n');

const vanguard = [
  'Account Number,Investment Name,Symbol,Shares,Share Price,Total Value',
  '12345,VANGUARD TOTAL STOCK MARKET ETF,VTI,100.00,$250.10,"$25,010.00"',
  '12345,VANGUARD FEDERAL MONEY MARKET,VMFXX,500.00,$1.00,$500.00',
].join('\n');

const ibkr = [
  'Financial Instrument Description,Symbol,Quantity,Mark Price,Cost Basis,Currency,Asset Class',
  '"APPLE INC",AAPL,50,"198.20",7500.00,USD,STK',
  '"AAPL OCT 2026 150 CALL",“AAPL  261120C00150000”,2,"4.10",800.00,USD,OPT',
].join('\n').replace('“AAPL  261120C00150000”', '"AAPL  261120C00150000"');

const chineseBroker = [
  '代码,名称,持仓数量,现价,成本价,市值,币种',
  '00700,腾讯控股,500,380.00,350.00,190000.00,HKD',
  '600519,贵州茅台,10,1500.00,1400.00,15000.00,CNY',
].join('\n');

describe('Fidelity export', () => {
  const r = parseHoldingsCsv(fidelity);
  it('detects format, account and rows', () => {
    expect(r.format).toBe('fidelity');
    expect(r.holdings.map((h) => h.symbol)).toEqual(['AAPL', 'NVDA', 'SPAXX']);
    expect(r.holdings[0].account).toBe('Z12345678');
    expect(errors(r.issues)).toEqual([]);
  });
  it('parses $ and thousands separators and -- placeholders', () => {
    const aapl = by(r.holdings, 'AAPL');
    expect(aapl.quantity).toBe(10);
    expect(aapl.price).toBe(180.5);
    expect(aapl.marketValue).toBe(1805);
    expect(aapl.costBasis).toBe(1500);
    const nvda = by(r.holdings, 'NVDA');
    expect(nvda.price).toBe(900);
    expect(nvda.costBasis).toBe(3200);
  });
  it('strips ** from money market symbol and classifies it as cash', () => {
    const spaxx = by(r.holdings, 'SPAXX');
    expect(spaxx.assetClass).toBe('cash');
    expect(spaxx.quantity).toBe(1234.56);
    expect(spaxx.price).toBe(1);
    expect(spaxx.costBasis).toBeNull();
  });
  it('drops the footer disclaimer', () => {
    expect(r.holdings.some((h) => /data and information|Date downloaded/i.test(h.name + h.symbol))).toBe(false);
  });
});

describe('Schwab positions', () => {
  const r = parseHoldingsCsv(schwab);
  it('reads the account from the preamble line', () => {
    expect(r.holdings.every((h) => h.account === 'Individual ...123')).toBe(true);
  });
  it('handles quoted fields and skips Account Total', () => {
    expect(r.holdings.map((h) => h.symbol)).toEqual(['MSFT', 'AAPL 11/20/2026 150.00 C']);
    expect(by(r.holdings, 'MSFT').marketValue).toBe(8200);
    expect(by(r.holdings, 'MSFT').price).toBe(410);
    expect(by(r.holdings, 'MSFT').costBasis).toBe(5000);
  });
  it('parses the option row: call, strike, expiry, multiplier', () => {
    const o = r.holdings[1];
    expect(o.assetClass).toBe('option');
    expect(o.optionType).toBe('call');
    expect(o.strike).toBe(150);
    expect(o.expiry).toBe('2026-11-20');
    expect(o.multiplier).toBe(100);
    expect(o.underlying).toBe('AAPL');
    expect(o.quantity).toBe(2);
    expect(o.price).toBe(3.5);
  });
});

describe('Vanguard export', () => {
  const r = parseHoldingsCsv(vanguard);
  it('maps Investment Name, Shares, Share Price and Total Value', () => {
    expect(r.format).toBe('vanguard');
    const vti = by(r.holdings, 'VTI');
    expect(vti.assetClass).toBe('etf');
    expect(vti.quantity).toBe(100);
    expect(vti.price).toBe(250.1);
    expect(vti.marketValue).toBe(25010);
    expect(vti.account).toBe('12345');
  });
  it('treats a money market fund as cash', () => {
    expect(by(r.holdings, 'VMFXX').assetClass).toBe('cash');
  });
});

describe('Interactive Brokers export', () => {
  const r = parseHoldingsCsv(ibkr);
  it('detects IBKR and maps Mark Price and Cost Basis', () => {
    expect(r.format).toBe('ibkr');
    const aapl = by(r.holdings, 'AAPL');
    expect(aapl.assetClass).toBe('stock');
    expect(aapl.price).toBe(198.2);
    expect(aapl.costBasis).toBe(7500);
    expect(aapl.currency).toBe('USD');
  });
  it('parses the OCC option symbol with the padded spaces', () => {
    const o = r.holdings[1];
    expect(o.assetClass).toBe('option');
    expect(o.underlying).toBe('AAPL');
    expect(o.optionType).toBe('call');
    expect(o.strike).toBe(150);
    expect(o.expiry).toBe('2026-11-20');
    expect(o.multiplier).toBe(100);
    expect(o.quantity).toBe(2);
  });
});

describe('Chinese broker export', () => {
  const r = parseHoldingsCsv(chineseBroker);
  it('reads Chinese headers and currencies', () => {
    expect(r.format).toBe('cn-broker');
    const hk = by(r.holdings, '00700');
    expect(hk.name).toBe('腾讯控股');
    expect(hk.currency).toBe('HKD');
    expect(hk.quantity).toBe(500);
    expect(hk.price).toBe(380);
    expect(hk.costBasis).toBe(175000);
    expect(by(r.holdings, '600519').currency).toBe('CNY');
    expect(errors(r.issues)).toEqual([]);
  });
});

describe('number and delimiter edge cases', () => {
  it('semicolon delimiter with European decimals', () => {
    const text = ['Symbol;Name;Quantity;Price;Market value', 'SAP;SAP SE;10;150,25;1.502,50', 'SIE;SIEMENS AG;1;1.234,56;1.234,56'].join('\n');
    const r = parseHoldingsCsv(text);
    const sap = by(r.holdings, 'SAP');
    expect(sap.price).toBe(150.25);
    expect(sap.marketValue).toBe(1502.5);
    expect(sap.quantity).toBe(10);
    expect(by(r.holdings, 'SIE').price).toBe(1234.56);
    expect(warns(r.issues)).toEqual([]);
  });

  it('strips a UTF-8 BOM before the header', () => {
    const r = parseHoldingsCsv('﻿Symbol,Quantity,Price\nMSFT,2,400\n');
    expect(r.holdings.map((h) => h.symbol)).toEqual(['MSFT']);
    expect(r.issues).toEqual([]);
  });

  it('reads parenthesised negatives as negative quantity', () => {
    const r = parseHoldingsCsv('Symbol,Description,Quantity,Price,Market Value\nSHRT,Short test,(5),10.00,(50.00)\n');
    const h = by(r.holdings, 'SHRT');
    expect(h.quantity).toBe(-5);
    expect(h.marketValue).toBe(-50);
    expect(h.price).toBe(10);
  });

  it('skips blank lines between rows', () => {
    const r = parseHoldingsCsv('Symbol,Quantity,Price\n\nMSFT,2,400\n\n\nGOOG,1,150\n\n');
    expect(r.holdings.map((h) => h.symbol)).toEqual(['MSFT', 'GOOG']);
  });
});

describe('row-level issues', () => {
  it('derives a missing quantity from market value and price with a warning', () => {
    const r = parseHoldingsCsv('Symbol,Description,Quantity,Price,Market Value\nMISS,Missing qty,,25.00,1000.00\n');
    expect(r.holdings).toHaveLength(1);
    expect(by(r.holdings, 'MISS').quantity).toBe(40);
    const w = warns(r.issues);
    expect(w).toHaveLength(1);
    expect(w[0].row).toBe(2);
    expect(w[0].message).toContain('缺少数量');
  });

  it('skips a row with an unparseable quantity and reports an error', () => {
    const r = parseHoldingsCsv('Symbol,Description,Quantity,Price,Market Value\nBAD,Bad qty,abc,,\nOK,Fine,3,10,30\n');
    expect(r.holdings.map((h) => h.symbol)).toEqual(['OK']);
    const e = errors(r.issues);
    expect(e).toHaveLength(1);
    expect(e[0].row).toBe(2);
    expect(e[0].message).toContain('数量无法识别');
    expect(e[0].message).toContain('abc');
  });

  it('warns when cost total and per-share cost disagree', () => {
    const r = parseHoldingsCsv('Symbol,Quantity,Cost Basis Total,Average Cost Basis\nAAPL,10,1000,150\n');
    expect(by(r.holdings, 'AAPL').costBasis).toBe(1000);
    expect(warns(r.issues).some((i) => i.message.includes('总成本和成本价'))).toBe(true);
  });
});

describe('header and empty input', () => {
  it('errors when there is no header row', () => {
    const r = parseHoldingsCsv('Name,Price,Value\nAAPL,1,2\n');
    expect(r.holdings).toEqual([]);
    expect(errors(r.issues)[0].message).toContain('没找到表头');
  });

  it('errors on an empty file', () => {
    const r = parseHoldingsCsv('');
    expect(r.holdings).toEqual([]);
    expect(r.format).toBe('unknown');
    expect(errors(r.issues)[0].message).toBe('文件是空的');
  });

  it('errors on whitespace-only input', () => {
    expect(errors(parseHoldingsCsv('  \n\t\n').issues)).toHaveLength(1);
  });

  it('errors when the header has no rows after it', () => {
    const r = parseHoldingsCsv('Symbol,Quantity,Price\n');
    expect(errors(r.issues)[0].message).toContain('表头之后没有可识别的持仓行');
  });
});

describe('mergeLots', () => {
  const text = [
    'Account Number,Symbol,Quantity,Price,Cost Basis Total,Acquired',
    'A1,AAPL,10,100,800,2024-01-02',
    'A1,AAPL,5,110,600,2025-03-04',
    'B2,AAPL,3,100,300,2025-06-01',
  ].join('\n');

  it('merges rows of the same account and symbol into one holding with lots', () => {
    const merged = mergeLots(parseHoldingsCsv(text).holdings);
    expect(merged).toHaveLength(2);
    const a1 = merged.find((m) => m.account === 'A1')!;
    expect(a1.quantity).toBe(15);
    expect(a1.costBasis).toBe(1400);
    expect(a1.marketValue).toBeNull();
    expect(a1.lots).toEqual([
      { quantity: 10, costBasis: 800, acquired: '2024-01-02' },
      { quantity: 5, costBasis: 600, acquired: '2025-03-04' },
    ]);
  });

  it('keeps the same symbol in a different account separate', () => {
    const merged = mergeLots(parseHoldingsCsv(text).holdings);
    const b2 = merged.find((m) => m.account === 'B2')!;
    expect(b2.quantity).toBe(3);
    expect(b2.lots).toHaveLength(1);
  });

  it('keeps same-account lots in different currencies separate', () => {
    const csv = [
      'Account,Symbol,Description,Quantity,Price,Cost Basis,Currency',
      'A1,XYZ,Example,10,100,1000,USD',
      'A1,XYZ,Example,10,100,8000,hkd',
    ].join('\n');

    const merged = mergeLots(parseHoldingsCsv(csv).holdings);
    expect(merged).toHaveLength(2);
    expect(merged.map(({ currency, quantity, costBasis }) => ({ currency, quantity, costBasis })).sort((a, b) => a.currency.localeCompare(b.currency))).toEqual([
      { currency: 'HKD', quantity: 10, costBasis: 8000 },
      { currency: 'USD', quantity: 10, costBasis: 1000 },
    ]);
  });
});

describe('parseOptionSymbol', () => {
  it('OCC format with padded spaces', () => {
    expect(parseOptionSymbol('AAPL  261120C00150000')).toEqual({ underlying: 'AAPL', expiry: '2026-11-20', type: 'call', strike: 150 });
  });
  it('Fidelity format with leading dash', () => {
    expect(parseOptionSymbol('-AAPL261120C150')).toEqual({ underlying: 'AAPL', expiry: '2026-11-20', type: 'call', strike: 150 });
  });
  it('Schwab format with slashed date', () => {
    expect(parseOptionSymbol('AAPL 11/20/2026 150.00 C')).toEqual({ underlying: 'AAPL', expiry: '2026-11-20', type: 'call', strike: 150 });
  });
  it('IB format with month abbreviation', () => {
    expect(parseOptionSymbol('AAPL 20NOV26 150 C')).toEqual({ underlying: 'AAPL', expiry: '2026-11-20', type: 'call', strike: 150 });
  });
  it('put in Schwab format', () => {
    expect(parseOptionSymbol('SPY 12/18/2026 400.00 P')).toEqual({ underlying: 'SPY', expiry: '2026-12-18', type: 'put', strike: 400 });
  });
  it('returns null for a plain stock symbol', () => {
    expect(parseOptionSymbol('AAPL')).toBeNull();
  });
});
