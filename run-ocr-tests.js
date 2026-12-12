// 纯 Node 断言测试：用真实 OCR fixture 验证 extractWordsFromData 的召回与过滤。
// 运行：node run-ocr-tests.js   （非零退出码 = 失败）
const fs = require('fs');
const path = require('path');

const wordList = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', 'english-dictation', 'src', 'lib', 'english-words.json'), 'utf8'));
globalThis.ENGLISH_WORDS = new Set(wordList);
console.log(`词典加载：${globalThis.ENGLISH_WORDS.size} 词`);

const ocr = require('./ocr-engine.js');
const fixture = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'ocr-fixtures', 'textbook-word-list.json'), 'utf8'));

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? '  → ' + detail : ''}`); }
}

// ---------- 用例 1：真实课本单词表（30 词）----------
console.log('\n用例 1：真实课本单词表 fixture');
const result = ocr.extractWordsFromData(fixture, []);
const got = new Set(result.words.map(w => w.word));

const expected = [
  'sale', 'dollar', 'color', 'black', 'white', 'red', 'green', 'blue', 'yellow',
  'big', 'small', 'short', 'long', 'clerk', 'help', 'want', 'here you are',
  'welcome', "you're welcome", 'example', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
];
for (const word of expected) {
  check(`提取「${word}」`, got.has(word), got.has(word) ? '' : '未提取；待确认里' + (result.uncertain.some(u => u.word === word) ? '有' : '也没有'));
}

const banned = [
  'n', 'v', 'adj', 'num', 'he', 'ad', 'ay', 'mg', 'nery', 'zi', 'brinee',
  'xaiean', 'meafenethel', 'ieee', 'thes', 'raez5', 'dre', 'der', 'bfa', 'be', 'ee',
];
for (const word of banned) {
  check(`禁止「${word}」误入`, !got.has(word));
}

let digitLeak = [];
let cjkLeak = [];
for (const w of result.words) {
  if (/\d/.test(w.word)) digitLeak.push(w.word);
  if (/[㐀-鿿]/.test(w.word)) cjkLeak.push(w.word);
}
check('结果不含数字', digitLeak.length === 0, digitLeak.join(','));
check('结果不含中文', cjkLeak.length === 0, cjkLeak.join(','));

// ---------- 用例 2：元数据行整行拒绝 ----------
console.log('\n用例 2：元数据行拒绝');
const meta = ocr.extractWordsFromData({
  lines: [
    { text: 'Page 38', words: [{ text: 'Page', confidence: 92 }, { text: '38', confidence: 95 }] },
    { text: 'Unit 3', words: [{ text: 'Unit', confidence: 90 }, { text: '3', confidence: 95 }] },
    { text: 'Lesson 5', words: [{ text: 'Lesson', confidence: 91 }, { text: '5', confidence: 94 }] },
  ],
}, []);
const metaGot = new Set(meta.words.map(w => w.word));
check('Page 38 被拒', !metaGot.has('page') && !metaGot.has('38'));
check('Unit 3 被拒', !metaGot.has('unit'));
check('Lesson 5 被拒', !metaGot.has('lesson'));

// ---------- 用例 3：双栏序号同行切段 ----------
console.log('\n用例 3：双栏序号同行');
const twoCol = ocr.extractWordsFromData({
  lines: [
    { text: '1. apple 7. teacher', words: [
      { text: '1.', confidence: 95 }, { text: 'apple', confidence: 90 },
      { text: '7.', confidence: 94 }, { text: 'teacher', confidence: 88 }] },
  ],
}, []);
const twoColGot = new Set(twoCol.words.map(w => w.word));
check('apple 提取', twoColGot.has('apple'));
check('teacher 提取', twoColGot.has('teacher'));

// ---------- 用例 4：低置信真实词进待确认 ----------
console.log('\n用例 4：待确认机制');
const low = ocr.extractWordsFromData({
  lines: [
    { text: 'banana', words: [{ text: 'banana', confidence: 55 }] },
  ],
}, []);
check('低置信 banana 不进主结果', !low.words.some(w => w.word === 'banana'));
check('低置信 banana 进待确认', low.uncertain.some(w => w.word === 'banana'));

// ---------- 用例 5：标题行与音标行拒绝 ----------
console.log('\n用例 5：标题行 / 音标行拒绝');
const titlePhonetic = ocr.extractWordsFromData({
  lines: [
    { text: 'My First Day at Senior High', words: [
      { text: 'My', confidence: 97 }, { text: 'First', confidence: 96 },
      { text: 'Day', confidence: 95 }, { text: 'at', confidence: 93 },
      { text: 'Senior', confidence: 96 }, { text: 'High', confidence: 97 }] },
    { text: '[ˈwebˌsaɪt]', words: [{ text: '[ˈwebˌsaɪt]', confidence: 80 }] },
    { text: "['ækə'demɪk]", words: [{ text: "['ækə'demɪk]", confidence: 78 }] },
    { text: "/'pensal/", words: [{ text: "/'pensal/", confidence: 82 }] },
    { text: "/'dik fanri/", words: [{ text: "/'dik", confidence: 75 }, { text: "fanri/", confidence: 70 }] },
    { text: 'Here you are. 拢517,', words: [
      { text: 'Here', confidence: 88 }, { text: 'you', confidence: 88 },
      { text: 'are.', confidence: 88 }, { text: '拢517,', confidence: 10 }] },
  ],
}, []);
const tpGot = new Set(titlePhonetic.words.map(w => w.word));
for (const w of ['my', 'first', 'day', 'at', 'senior', 'high', 'web', 'pensal', 'dik', 'fanri']) {
  check(`标题/音标词「${w}」被拒`, !tpGot.has(w));
}
check('小写词组 here you are 不受标题规则影响', tpGot.has('here you are'));

console.log(`\n===== 结果：${passed} 通过，${failed} 失败 =====`);
process.exit(failed === 0 ? 0 : 1);
