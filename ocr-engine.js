(function(root) {
  'use strict';

  const LABEL_PATTERN = /^\s*\d{1,3}\s*[.)、:：-]\s*/;
  const BULLET_PATTERN = /^\s*[•·*\-–—]\s*/;
  const POS_PATTERN = /^(?:n|v|vt|vi|adj|adv|pron|prep|conj|art|num|int|aux|abbr)\.?$/i;
  const CJK_PATTERN = /[㐀-鿿豈-﫿]/;
  const CLEAN_WORD_PATTERN = /^[A-Za-z]+(?:['-][A-Za-z]+)*\.?$/;
  const BLOCKED = new Set(['http', 'https', 'www', 'com', 'net', 'org', 'jpg', 'jpeg', 'png', 'pdf']);
  const META_WORDS = new Set([
    'page', 'unit', 'lesson', 'module', 'part', 'section', 'exercise', 'grade',
    'book', 'name', 'class', 'date', 'score', 'total', 'number', 'chapter',
    'test', 'quiz', 'worksheet', 'english', 'vocabulary', 'word', 'words',
    'list', 'contents', 'index',
  ]);
  const UNCERTAIN_MARGIN = 15;
  // 音标符号（IPA）——出现即视为音标内容
  const PHONETIC_PATTERN = /[ˈˌːæɑɒɔəɜɪʊθðʃʒŋʧʤ]/;

  function normalizeWord(raw) {
    const word = String(raw || '').normalize('NFKC').toLowerCase()
      .replace(/[’‘`´]/g, "'")
      .replace(/[‐‑‒–—]/g, '-')
      .replace(LABEL_PATTERN, '')
      .replace(BULLET_PATTERN, '')
      .replace(/\s+/g, ' ').trim()
      .replace(/^[^a-z0-9]+/, '')
      .replace(/[^a-z0-9]+$/, '');
    if (!word || word.length > 48 || /\d/.test(word)) return '';
    const parts = word.split(' ');
    if (parts.length > 4) return '';
    for (const part of parts) {
      if (!part || part.length > 24 || !/^[a-z]+(?:['-][a-z]+)*$/.test(part) ||
          /(.)\1\1/.test(part) || (part.length === 1 && part !== 'a' && part !== 'i')) return '';
    }
    return word;
  }

  function isRealEnglishWord(raw) {
    const word = normalizeWord(raw);
    if (!word || !root.ENGLISH_WORDS || typeof root.ENGLISH_WORDS.has !== 'function') return false;
    return word.split(' ').every(part => {
      if (BLOCKED.has(part)) return false;
      if (root.ENGLISH_WORDS.has(part)) return true;
      const possessiveBase = part.match(/^([a-z]+)'s$/)?.[1];
      if (possessiveBase) return root.ENGLISH_WORDS.has(possessiveBase);
      if (part.includes('-') || part.includes("'")) {
        return part.split(/[-']/).filter(Boolean).every(p => root.ENGLISH_WORDS.has(p));
      }
      return false;
    });
  }

  function confidenceThreshold(word) {
    if (word.length <= 2) return 90;
    if (word.length === 3) return 85;
    if (word.length <= 5) return 70;
    return 65;
  }

  function vocabularyThreshold(word) {
    if (word.length <= 2) return 78;
    if (word.length === 3) return 72;
    if (word.length <= 5) return 52;
    return 48;
  }

  function groupWordsIntoLines(data) {
    if (Array.isArray(data.lines) && data.lines.length > 0) {
      return data.lines.map(line => Array.isArray(line) ? line : (Array.isArray(line.words) ? line.words : [])).filter(line => line.length > 0);
    }
    const words = Array.isArray(data.words) ? data.words.filter(word => word && word.text) : [];
    if (words.length === 0) return [];
    if (words.some(word => !word.bbox)) return words.map(word => [word]);

    const heights = words.map(word => Math.max(1, word.bbox.y1 - word.bbox.y0)).sort((a, b) => a - b);
    const medianHeight = heights[Math.floor(heights.length / 2)];
    const tolerance = Math.max(10, medianHeight * 0.65);
    const sorted = words.slice().sort((a, b) => {
      const ay = (a.bbox.y0 + a.bbox.y1) / 2;
      const by = (b.bbox.y0 + b.bbox.y1) / 2;
      return ay - by || a.bbox.x0 - b.bbox.x0;
    });
    const lines = [];
    for (const word of sorted) {
      const center = (word.bbox.y0 + word.bbox.y1) / 2;
      let line = lines[lines.length - 1];
      if (!line || Math.abs(center - line.center) > tolerance) {
        line = { center, words: [] };
        lines.push(line);
      }
      line.words.push(word);
      line.center = line.words.reduce((sum, item) => sum + (item.bbox.y0 + item.bbox.y1) / 2, 0) / line.words.length;
    }
    return lines.map(line => line.words.sort((a, b) => a.bbox.x0 - b.bbox.x0));
  }

  function stripLineLabel(raw) {
    return String(raw || '').replace(LABEL_PATTERN, '').replace(BULLET_PATTERN, '').trim();
  }

  function splitLineAtLabels(line) {
    const segments = [];
    let current = [];
    for (const candidate of line) {
      const raw = String(candidate.text || '').trim();
      const isLabel = LABEL_PATTERN.test(raw) && stripLineLabel(raw) === '';
      if (isLabel && current.length > 0) {
        segments.push(current);
        current = [];
      }
      current.push(candidate);
    }
    if (current.length > 0) segments.push(current);
    return segments;
  }

  function averageConfidence(tokens) {
    if (tokens.length === 0) return 0;
    return tokens.reduce((sum, token) => sum + (Number(token.confidence) || 0), 0) / tokens.length;
  }

  // 从行首收集主词/短语：遇词性标记、中文、序号、非「干净单词」字符即停。
  function extractHeadword(line) {
    const picked = [];
    for (const candidate of line) {
      const raw = String(candidate.text || '').trim();
      const text = stripLineLabel(raw);
      if (!text) {
        if (picked.length > 0) break;
        continue;
      }
      if (POS_PATTERN.test(text) || CJK_PATTERN.test(text)) break;
      if (/^\d{1,3}[.)、:：-]?$/.test(text)) break;
      // 只接受干净单词（允许词内撇号/连字符、词尾句点），挡住 ad]. 这类半垃圾 token
      if (!CLEAN_WORD_PATTERN.test(text)) {
        if (picked.length > 0) break;
        continue;
      }
      picked.push({ ...candidate, text });
      if (picked.length >= 4) break;
    }
    if (picked.length === 0) return null;
    const word = normalizeWord(picked.map(token => token.text).join(' '));
    if (!word) return null;
    return { word, confidence: averageConfidence(picked) };
  }

  function looksLikeVocabularyLine(line) {
    return line.some(candidate => {
      const text = stripLineLabel(candidate.text);
      return CJK_PATTERN.test(text) || POS_PATTERN.test(text);
    });
  }

  function isMetadataOnlyLine(line) {
    const english = line.map(candidate => stripLineLabel(candidate.text))
      .filter(text => text && /[A-Za-z]/.test(text) && !/\d/.test(text));
    const hasNumber = line.some(candidate => /\d/.test(String(candidate.text || '')));
    if (!hasNumber || english.length === 0) return false;
    const dictionaryWords = english.filter(text => isRealEnglishWord(text));
    return dictionaryWords.length > 0 &&
      dictionaryWords.every(text => META_WORDS.has(normalizeWord(text)));
  }

  function isLeadWordToken(text) {
    if (/\d/.test(text) || CJK_PATTERN.test(text) || POS_PATTERN.test(text)) return false;
    const word = normalizeWord(text);
    if (!word) return false;
    if (isRealEnglishWord(word)) return true;
    // 未入词典但形态合法的词也允许作为行首（靠后续词典门槛兜底）
    return word.split(' ').every(part => part.replace(/['-]/g, '').length >= 2);
  }

  function isGarbageToken(text) {
    if (/\d/.test(text)) return true;
    if (CJK_PATTERN.test(text) || POS_PATTERN.test(text)) return true;
    const word = normalizeWord(text);
    if (!word) return true;
    return !isRealEnglishWord(word);
  }

  // 「垃圾尾巴」行：以真实英文词开头、尾部全是乱码/数字（如 "You're welcome. RAEZ5,"），
  // 没有词性/中文标记，但明显是单词表行。
  function looksLikeGarbageTailLine(tokens) {
    let leadEnd = 0;
    while (leadEnd < tokens.length && isLeadWordToken(tokens[leadEnd].text)) leadEnd++;
    if (leadEnd === 0 || leadEnd > 4 || leadEnd === tokens.length) return false;
    for (let i = leadEnd; i < tokens.length; i++) {
      if (!isGarbageToken(tokens[i].text)) return false;
    }
    return true;
  }

  // 标题/句子行：≥3 个纯英文单词、无词性/中文标记，且多为首字母大写
  // （如 "My First Day at Senior High"）——不是单词表词条，整行跳过。
  function looksLikeTitleLine(tokens) {
    if (tokens.length < 3) return false;
    let capitalized = 0;
    for (const token of tokens) {
      const text = String(token.text || '').trim().replace(/\.$/, '');
      if (!/^[A-Za-z][A-Za-z''-]*$/.test(text)) return false;
      if (/^[A-Z][a-z]/.test(text)) capitalized++;
    }
    return capitalized >= 2 && capitalized / tokens.length >= 0.5;
  }

  // 音标行：含 IPA 符号、成对方括号（[ˈwebˌsaɪt]）或斜杠音标（/'pensal/），整行跳过。
  function looksLikePhoneticLine(tokens) {
    const text = tokens.map(token => String(token.text || '')).join(' ');
    if (PHONETIC_PATTERN.test(text)) return true;
    if (text.includes('[') && text.includes(']')) return true;
    // 斜杠式音标：某个 token 以 / 开头或结尾（单词表正文不会这样写）
    return tokens.some(token => /^\/.+/.test(String(token.text || '').trim()) || /.+\/$/.test(String(token.text || '').trim()));
  }

  function extractWordsFromData(data, existingWords, options) {
    const existing = new Set(existingWords || []);
    const minBoost = Number(options && options.minBoost) || 0;
    const found = new Map();
    const uncertain = new Map();
    let rejectedCount = 0;
    let lines = groupWordsIntoLines(data || {});

    if (lines.length === 0 && data && data.text) {
      const confidence = Number(data.confidence) || 0;
      lines = String(data.text).split(/\n+/).map(text => text.split(/\s+/).filter(Boolean).map(word => ({
        text: word,
        confidence,
      }))).filter(line => line.length > 0);
    }

    const addCandidate = (candidate, thresholdFor) => {
      const raw = String(candidate.word || candidate.text || '').trim();
      const word = normalizeWord(raw);
      const confidence = Number(candidate.confidence);
      if (!word || !isRealEnglishWord(word) || !Number.isFinite(confidence) || existing.has(word)) {
        if (raw) rejectedCount++;
        return;
      }
      const threshold = thresholdFor(word) + minBoost;
      if (confidence < threshold) {
        // 词典合法但置信度略低 → 待确认，不静默漏词
        if (confidence >= threshold - UNCERTAIN_MARGIN &&
            (!uncertain.has(word) || uncertain.get(word).confidence < confidence)) {
          uncertain.set(word, { word, confidence });
        }
        if (raw) rejectedCount++;
        return;
      }
      if (!found.has(word) || found.get(word).confidence < confidence) {
        found.set(word, { word, confidence });
      }
    };

    const addHeadword = (segment) => {
      const headword = extractHeadword(segment);
      if (!headword) return;
      if (isRealEnglishWord(headword.word)) {
        addCandidate(headword, vocabularyThreshold);
        return;
      }
      // 短语整体过不了词典（如 you're 的 re 缺失）→ 逐词回退，不整行丢弃
      let addedAny = false;
      for (const part of headword.word.split(' ')) {
        if (isRealEnglishWord(part)) {
          addCandidate({ word: part, confidence: headword.confidence }, vocabularyThreshold);
          addedAny = true;
        }
      }
      if (!addedAny) rejectedCount++;
    };

    for (const originalLine of lines) {
      const segments = splitLineAtLabels(originalLine);
      for (const segment of segments) {
        const tokens = segment.map(candidate => {
          const text = stripLineLabel(candidate.text);
          return text ? { ...candidate, text } : null;
        }).filter(Boolean);

        if (tokens.length === 0) continue;

        if (looksLikeVocabularyLine(segment)) {
          addHeadword(segment);
          continue;
        }

        if (isMetadataOnlyLine(segment)) {
          rejectedCount += tokens.length;
          continue;
        }

        if (looksLikePhoneticLine(tokens)) {
          rejectedCount += tokens.length;
          continue;
        }

        if (looksLikeTitleLine(tokens)) {
          rejectedCount += tokens.length;
          continue;
        }

        if (looksLikeGarbageTailLine(tokens)) {
          addHeadword(segment);
          continue;
        }

        for (const candidate of tokens) {
          if (/\d/.test(candidate.text)) {
            rejectedCount++;
            continue;
          }
          addCandidate(candidate, confidenceThreshold);
        }
      }
    }

    // 已进入主结果的词不再重复出现在待确认里
    for (const word of found.keys()) uncertain.delete(word);

    const words = Array.from(found.values());
    return {
      words,
      uncertain: Array.from(uncertain.values()),
      rejectedCount,
      meanConfidence: words.length ? words.reduce((sum, item) => sum + item.confidence, 0) / words.length : 0,
    };
  }

  function loadImage(source) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('图片读取失败，请换一张图片'));
      image.src = source;
    });
  }

  async function prepareImageForOcr(image, angle) {
    const maxSide = Math.max(image.naturalWidth, image.naturalHeight);
    let scale = 1;
    if (maxSide < 1800) scale = Math.min(3, 1800 / maxSide);
    if (maxSide > 3000) scale = 3000 / maxSide;
    const drawWidth = Math.max(1, Math.round(image.naturalWidth * scale));
    const drawHeight = Math.max(1, Math.round(image.naturalHeight * scale));
    const quarterTurn = angle % 180 !== 0;
    const canvas = document.createElement('canvas');
    canvas.width = quarterTurn ? drawHeight : drawWidth;
    canvas.height = quarterTurn ? drawWidth : drawHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(angle * Math.PI / 180);
    ctx.drawImage(image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);

    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = pixels.data;
    const histogram = new Uint32Array(256);
    let brightnessSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const gray = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
      data[i] = data[i + 1] = data[i + 2] = gray;
      histogram[gray]++;
      brightnessSum += gray;
    }
    const total = canvas.width * canvas.height;
    const findPercentile = ratio => {
      let count = 0;
      for (let i = 0; i < 256; i++) {
        count += histogram[i];
        if (count >= total * ratio) return i;
      }
      return 255;
    };
    const low = findPercentile(0.02);
    const high = findPercentile(0.98);
    if (high - low > 30) {
      for (let i = 0; i < data.length; i += 4) {
        const value = Math.max(0, Math.min(255, Math.round((data[i] - low) * 255 / (high - low))));
        data[i] = data[i + 1] = data[i + 2] = value;
      }
    }
    if (brightnessSum / total < 127) {
      for (let i = 0; i < data.length; i += 4) {
        data[i] = data[i + 1] = data[i + 2] = 255 - data[i];
      }
    }
    ctx.putImageData(pixels, 0, 0);

    // Tesseract handles tightly cropped text more reliably with a small white border.
    const bordered = document.createElement('canvas');
    bordered.width = canvas.width + 64;
    bordered.height = canvas.height + 64;
    const borderCtx = bordered.getContext('2d');
    borderCtx.fillStyle = '#ffffff';
    borderCtx.fillRect(0, 0, bordered.width, bordered.height);
    borderCtx.drawImage(canvas, 32, 32);
    return bordered.toDataURL('image/png');
  }

  async function createOcrWorker(logger) {
    // 全部资源本地化：worker/core wasm/语言包随站点分发，不依赖任何外部 CDN
    const worker = await Tesseract.createWorker('eng', 1, {
      logger,
      workerPath: './vendor/worker.min.js',
      corePath: './vendor',
      langPath: './tessdata',
      gzip: true,
    }, {
      load_system_dawg: '1',
      load_freq_dawg: '1',
    });
    await worker.setParameters({
      tessedit_pageseg_mode: '3',
      preserve_interword_spaces: '1',
    });
    return worker;
  }

  function mergeExtracted(results) {
    const found = new Map();
    const uncertain = new Map();
    let rejectedCount = 0;
    for (const result of results) {
      rejectedCount = Math.max(rejectedCount, result.rejectedCount || 0);
      for (const item of result.words || []) {
        if (!found.has(item.word) || found.get(item.word).confidence < item.confidence) {
          found.set(item.word, item);
        }
      }
      for (const item of result.uncertain || []) {
        if (!uncertain.has(item.word) || uncertain.get(item.word).confidence < item.confidence) {
          uncertain.set(item.word, item);
        }
      }
    }
    for (const word of found.keys()) uncertain.delete(word);
    const words = Array.from(found.values());
    return {
      words,
      uncertain: Array.from(uncertain.values()),
      rejectedCount,
      meanConfidence: words.length ? words.reduce((sum, item) => sum + item.confidence, 0) / words.length : 0,
    };
  }

  async function recognizeWordsFromImage(source, options) {
    const image = await loadImage(source);
    // 支持传入多个 worker：多个版面模式真并行，总耗时≈单遍，不降质量
    const workers = (options.workers && options.workers.length ? options.workers : [options.worker]).filter(Boolean);
    if (workers.length === 0) throw new Error('缺少 OCR worker');
    const existingWords = options.existingWords || [];
    const onPass = options.onPass || (() => {});
    const modes = options.modes || ['3', '6', '11'];

    async function runPass(prepared, angle, psm, worker) {
      await worker.setParameters({
        tessedit_pageseg_mode: psm,
        preserve_interword_spaces: '1',
      });
      const result = await worker.recognize(prepared, {}, { words: true, lines: true });
      // 稀疏文本模式（PSM 11）误报多，统一抬高 5 分门槛
      const extracted = extractWordsFromData(result.data, existingWords, { minBoost: psm === '11' ? 5 : 0 });
      return { ...extracted, angle, psm };
    }

    async function runAngle(angle) {
      onPass(angle, modes.length);
      // 同一角度的图像预处理只做一次，多个版面模式共用（不损失质量）
      const prepared = await prepareImageForOcr(image, angle);
      const results = await Promise.all(
        modes.map((psm, index) => runPass(prepared, angle, psm, workers[index % workers.length]))
      );
      return mergeExtracted(results);
    }

    let best = await runAngle(0);
    if (best.words.length < 3 || best.meanConfidence < 60) {
      for (const angle of [90, 180, 270]) {
        const candidate = await runAngle(angle);
        const bestScore = best.words.length * Math.max(best.meanConfidence, 1);
        const candidateScore = candidate.words.length * Math.max(candidate.meanConfidence, 1);
        if (candidateScore > bestScore) best = candidate;
      }
    }
    return best;
  }

  const api = {
    normalizeWord,
    isRealEnglishWord,
    confidenceThreshold,
    vocabularyThreshold,
    extractWordsFromData,
    groupWordsIntoLines,
    prepareImageForOcr,
    createOcrWorker,
    recognizeWordsFromImage,
  };
  if (typeof window !== 'undefined') root.DictationOCR = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
