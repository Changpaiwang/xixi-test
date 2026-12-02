/* 只在 Android 外殼內啟用：把原生語音辨識包成 SpeechRecognition。網頁瀏覽器中 XixiNative 不存在，此檔不做任何事。 */
(function () {
  var N = window.XixiNative;
  if (!N) return;
  var cur = null, ended = true;
  function SR() { this.lang = 'zh-TW'; this.interimResults = false; this.maxAlternatives = 1; }
  SR.prototype.start = function () { cur = this; ended = false; N.startListening(this.lang); };
  SR.prototype.stop = function () { N.stopListening(); };
  SR.prototype.abort = function () { N.cancelListening(); };
  function finish() { if (ended || !cur) return; ended = true; var r = cur; cur = null; if (r.onend) r.onend({}); }
  window.__xixiSpeech = {
    result: function (text) { if (cur && cur.onresult) cur.onresult({ results: [[{ transcript: text, confidence: 1 }]] }); finish(); },
    error: function (code) { if (cur && cur.onerror) cur.onerror({ error: code }); finish(); },
    end: finish
  };
  window.SpeechRecognition = SR;
})();
