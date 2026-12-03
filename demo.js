/* 合成示範資料：代號、名稱、持股與配息公告都是虛構（8881～8884 不是任何真實標的），不代表任何真實證券。 */
var DEMO = {
  stocks: { '8881': ['範例高息基金甲', 22.5, 'L'], '8882': ['範例高息基金乙', 37.5, 'L'], '8883': ['範例科技公司', 1050, 'L'], '8884': ['範例金融公司', 30, 'L'] },
  trades: [
    { id: 't1', date: '2025-06-10', code: '8881', side: 'buy', shares: 10000, price: 22.10 },
    { id: 't2', date: '2026-03-05', code: '8881', side: 'buy', shares: 8000, price: 21.80 },
    { id: 't3', date: '2026-08-20', code: '8881', side: 'sell', shares: 2000, price: 23.50 },
    { id: 't4', date: '2026-01-15', code: '8882', side: 'buy', shares: 10000, price: 37.20 },
    { id: 't5', date: '2025-09-01', code: '8883', side: 'buy', shares: 100, price: 1050 },
    { id: 't6', date: '2026-02-10', code: '8884', side: 'buy', shares: 3000, price: 30.00 }
  ],
  announcements: [
    { id: 'a1', code: '8881', exDate: '2026-03-17', payDate: '2026-04-14', cash: 0.72, stockRatio: 0, src: '合成' },
    { id: 'a2', code: '8881', exDate: '2026-06-16', payDate: '2026-07-13', cash: 0.72, stockRatio: 0, src: '合成' },
    { id: 'a3', code: '8881', exDate: '2026-09-16', payDate: '2026-10-14', cash: 0.72, stockRatio: 0, src: '合成' },
    { id: 'a4', code: '8882', exDate: '2026-07-16', payDate: '2026-08-12', cash: 1.07, stockRatio: 0, src: '合成' },
    { id: 'a5', code: '8883', exDate: '2026-09-11', payDate: '2026-10-09', cash: 5.0, stockRatio: 0, src: '合成' },
    { id: 'a6', code: '8884', exDate: '2026-07-21', payDate: '2026-08-21', cash: 0.7, stockRatio: 0.05, src: '合成' },
    { id: 'a7', code: '8882', exDate: '2026-10-21', payDate: '2026-11-13', cash: 1.0, stockRatio: 0, src: '合成' }
  ]
};
if (typeof STOCKS !== 'undefined') Object.assign(STOCKS, DEMO.stocks);
if (typeof module !== 'undefined') module.exports = DEMO;
