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

DEMO.settings = function (state) {
  return '<div class="card"><h3>測試：模擬配息公告</h3><div class="f"><label>代號</label><input id="annCode" placeholder="輸入代號"><label>每股現金</label><input id="annCash" type="number" step="0.001" value="1.25">' +
      '<label>每股配股</label><input id="annStock" type="number" step="0.001" value="0"><label>除息日</label><input id="annEx" type="date" value="2026-12-16"><label>發放日</label><input id="annPay" type="date" value="2027-01-14"></div>' +
      '<button class="btn full" id="annAdd">加入公告</button></div>' +
      '<div class="card"><h3>測試：把「今天」設成</h3><div class="say"><input id="tDate" type="date" value="' + (state.testDate || '') + '"><button class="btn" id="tSet">設定</button><button class="btn sec" id="tClr">回到真實日期</button></div></div>';
};
DEMO.notice = '<b>4. 內測版。</b>內測版的交易及配息公告為合成示範資料，不代表任何真實持股或公告。';
DEMO.cloudDisclosure = '本次內測的雲端備份為本機模擬，資料不會上傳。';
DEMO.announcementSource = '測試模擬';
