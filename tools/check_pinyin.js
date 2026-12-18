#!/usr/bin/env node
/* ============================================================
 * 古诗背诵工作台 · 拼音标注自检（无需联网、无需依赖）
 *
 * 用法：
 *     node tools/check_pinyin.js
 *
 * 检查内容：
 *   1. 目录里每一句诗都有拼音条目，且音节数 = 汉字数（一一对应）；
 *   2. 每个音节都是合法拼音，且除约定的轻声外都带声调；
 *   3. 「一」一律 yī、「不」一律 bù（标本调，与教材注音一致）；
 *   4. 高频多音字在具体诗句里的读音是否与人工核定的一致；
 *   5. pinyin.js 里没有目录之外的多余条目。
 * 任何一项不通过都会以非零退出码结束。
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
function load(file) {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
  return ctx.window;
}

const cat = load('catalog.js').DEFAULT_CATALOG;
const dict = load('pinyin.js').POEM_PINYIN || {};
const isHan = ch => /[\u3400-\u9fff]/.test(ch);
const SYL = /^[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜü]+$/;
const TONED = /[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/;
// 约定可以读轻声的音节：子 zi（燕子/梅子/杏子）、了 le、的 de、么 me、蓬 peng（莲蓬）
const NEUTRAL_OK = new Set(['子:zi', '了:le', '的:de', '么:me', '蓬:peng']);

const lines = [];
cat.levels.forEach(lv => lv.poems.forEach(p => (p.l || []).forEach(line => lines.push({ poem: p.t, line }))));

const errs = [];
const seen = new Set();
for (const { poem, line } of lines) {
  const raw = dict[line];
  const han = (line.match(/[\u3400-\u9fff]/g) || []);
  if (!raw) { errs.push(`缺拼音：${poem}「${line}」`); continue; }
  const pys = raw.split(' ');
  if (pys.length !== han.length) {
    errs.push(`音节数不符：${poem}「${line}」汉字 ${han.length} 个，拼音 ${pys.length} 个`);
    continue;
  }
  seen.add(line);
  for (let i = 0; i < han.length; i++) {
    const c = han[i], py = pys[i];
    if (!SYL.test(py)) { errs.push(`非法音节：${poem}「${line}」${c}=${py}`); continue; }
    if (!TONED.test(py) && !NEUTRAL_OK.has(c + ':' + py)) {
      errs.push(`缺声调：${poem}「${line}」${c}=${py}`);
    }
    if (c === '一' && py !== 'yī') errs.push(`「一」应标本调 yī：${poem}「${line}」-> ${py}`);
    if (c === '不' && py !== 'bù') errs.push(`「不」应标本调 bù：${poem}「${line}」-> ${py}`);
  }
}

// —— 高频多音字 · 按诗句语境的核定读音（片段 -> 期望拼音）——
const CONTEXTS = [
  ['飞将在', 'fēi jiàng zài', '将 jiàng，将领'],
  ['当银铮', 'dàng yín zhēng', '当 dàng，当作'],
  ['盛来', 'chéng lái', '盛 chéng，盛起'],
  ['花重锦官城', 'huā zhòng jǐn guān chéng', '重 zhòng，沉甸甸'],
  ['万重山', 'wàn chóng shān', '重 chóng，层层'],
  ['数重山', 'shù chóng shān', '重 chóng，几重'],
  ['山重水复', 'shān chóng shuǐ fù', '重 chóng，一重又一重'],
  ['重阳', 'chóng yáng', '重 chóng，重阳节'],
  ['重抖擞', 'chóng dǒu sǒu', '重 chóng，重新'],
  ['见牛羊', 'xiàn niú yáng', '见 xiàn，同「现」'],
  ['忽见', 'hū xiàn', '见 xiàn，同「现」'],
  ['草长莺飞', 'cǎo zhǎng yīng fēi', '长 zhǎng，生长'],
  ['一行白鹭', 'yī háng bái lù', '行 háng，行列'],
  ['朝雨', 'zhāo yǔ', '朝 zhāo，早晨'],
  ['朝辞', 'zhāo cí', '朝 zhāo，早晨'],
  ['朝露', 'zhāo lù', '朝 zhāo，早晨'],
  ['曲项', 'qū xiàng', '曲 qū，弯曲'],
  ['九曲', 'jiǔ qū', '曲 qū，曲折'],
  ['此曲', 'cǐ qǔ', '曲 qǔ，曲子'],
  ['曲儿小', 'qǔ ér xiǎo', '曲 qǔ，曲调'],
  ['还乡', 'huán xiāng', '还 huán，回'],
  ['照我还', 'zhào wǒ huán', '还 huán，回家'],
  ['一日还', 'yī rì huán', '还 huán，返回'],
  ['人未还', 'rén wèi huán', '还 huán，回来'],
  ['终不还', 'zhōng bù huán', '还 huán，回来'],
  ['还来就菊', 'huán lái jiù jú', '还 huán，再回来'],
  ['牧马还', 'mù mǎ huán', '还 huán，返回'],
  ['还坚劲', 'hái jiān jìng', '还 hái，仍然；劲 jìng'],
  ['还在', 'hái zài', '还 hái，仍然'],
  ['不应人', 'bù yìng rén', '应 yìng，应答'],
  ['兴尽', 'xìng jìn', '兴 xìng，兴致'],
  ['场圃', 'cháng pǔ', '场 cháng，打谷场'],
  ['亡赖', 'wú lài', '亡 wú，同「无」'],
  ['卧剥', 'wò bāo', '剥 bāo，剥开'],
  ['衣裳', 'yī cháng', '裳 cháng，古读下衣'],
  ['岱宗夫如何', 'dài zōng fú rú hé', '夫 fú，语气词'],
  ['简朴', 'jiǎn pǔ', '朴 pǔ，质朴'],
  ['著此身', 'zhuó cǐ shēn', '著 zhuó，附着'],
  ['更著风和雨', 'gèng zhuó fēng hé yǔ', '著 zhuó，遭受'],
  ['供耕织', 'gòng gēng zhī', '供 gòng，从事'],
  ['学种瓜', 'xué zhòng guā', '种 zhòng，种植'],
  ['春种一粒粟', 'chūn zhòng yī lì sù', '种 zhòng，播种'],
  ['为有暗香来', 'wèi yǒu àn xiāng lái', '为 wèi，因为'],
  ['为有源头', 'wèi yǒu yuán tóu', '为 wèi，因为'],
  ['为谁辛苦', 'wèi shuí xīn kǔ', '为 wèi，为了'],
  ['死亦为鬼雄', 'sǐ yì wéi guǐ xióng', '为 wéi，是'],
  ['独在异乡为异客', 'dú zài yì xiāng wéi yì kè', '为 wéi，作为'],
  ['此地一为别', 'cǐ dì yī wéi bié', '为 wéi，做/成为'],
  ['无为在歧路', 'wú wéi zài qí lù', '为 wéi，不必'],
  ['一水间', 'yī shuǐ jiàn', '间 jiàn，隔开'],
  ['笼盖', 'lǒng gài', '笼 lǒng，笼罩'],
  ['月笼沙', 'yuè lǒng shā', '笼 lǒng，笼罩'],
  ['未肯降', 'wèi kěn xiáng', '降 xiáng，服输'],
  ['降人才', 'jiàng rén cái', '降 jiàng，降落/产生'],
  ['没马蹄', 'mò mǎ tí', '没 mò，淹没'],
  ['没在石棱中', 'mò zài shí léng zhōng', '没 mò，隐没'],
  ['挑促织', 'tiǎo cù zhī', '挑 tiǎo，拨弄'],
  ['才了', 'cái liǎo', '了 liǎo，结束'],
  ['未了', 'wèi liǎo', '了 liǎo，完结'],
  ['那得', 'nǎ dé', '那 nǎ，哪'],
  ['雨雪霏霏', 'yù xuě fēi fēi', '雨 yù，下（雪）'],
  ['华叶衰', 'huā yè shuāi', '华 huā，同「花」；衰 shuāi'],
  ['桂华', 'guì huā', '华 huā，同「花」'],
  ['灼灼其华', 'zhuó zhuó qí huā', '华 huā，同「花」'],
  ['石径斜', 'shí jìng xié', '斜 xié（现行规范今读）'],
  ['御柳斜', 'yù liǔ xié', '斜 xié'],
  ['日渐斜', 'rì jiàn xié', '斜 xié'],
  ['郭外斜', 'guō wài xié', '斜 xié'],
  ['鬓毛衰', 'bìn máo shuāi', '衰 shuāi（现行规范今读）'],
  ['轻骑逐', 'qīng qí zhú', '骑 qí（现行规范今读）'],
  ['一骑红尘', 'yī qí hóng chén', '骑 qí（现行规范今读）'],
  ['牧童骑黄牛', 'mù tóng qí huáng niú', '骑 qí，骑马'],
  ['不教胡马', 'bù jiào hú mǎ', '教 jiào，使、让'],
  ['自在行', 'zì zài xíng', '行 xíng，行走'],
  ['山行', 'shān xíng', '行 xíng，行走'],
  ['京口瓜洲一水间', 'jīng kǒu guā zhōu yī shuǐ jiàn', '间 jiàn，隔开']
];

function slicePinyin(line) {
  const pys = dict[line] ? dict[line].split(' ') : [];
  const out = [];
  let k = 0;
  for (const ch of line) {
    if (isHan(ch)) { out.push([ch, pys[k++]]); } else { out.push([ch, null]); }
  }
  return out;
}

for (const [frag, expect, why] of CONTEXTS) {
  const hits = Object.keys(dict).filter(l => l.includes(frag));
  if (!hits.length) { errs.push(`校音用例的诗句不在表里：${frag}（${why}）`); continue; }
  for (const line of hits) {
    const pairs = slicePinyin(line);
    const idx = line.indexOf(frag);
    // 找到片段起始汉字位置
    let hanBefore = 0;
    for (let i = 0; i < idx; i++) if (isHan(line[i])) hanBefore++;
    const want = expect.split(' ');
    const got = want.map((_, j) => {
      // 第 j 个音节对应片段里的第 j 个汉字
      let cnt = -1;
      for (let i = idx; i < line.length; i++) {
        if (isHan(line[i])) { cnt++; if (cnt === j) return pairs[i][1]; }
      }
      return null;
    });
    if (got.join(' ') !== expect) {
      errs.push(`多音字读音不符：${frag}（${why}）\n    诗句：${line}\n    期望：${expect}\n    实际：${got.join(' ')}`);
    }
  }
}

// 多余条目
const allLines = new Set(lines.map(x => x.line));
for (const k of Object.keys(dict)) {
  if (!allLines.has(k)) errs.push(`目录里没有这句，pinyin.js 多余条目：「${k}」`);
}

console.log(`目录诗句（含重复）：${lines.length}，唯一 ${allLines.size} 句；拼音条目 ${Object.keys(dict).length} 条；多音字用例 ${CONTEXTS.length} 组`);
if (errs.length) {
  console.error(`\n✗ 未通过，共 ${errs.length} 条问题：`);
  errs.slice(0, 40).forEach(e => console.error('  - ' + e));
  process.exit(1);
} else {
  console.log('✓ 全部通过：覆盖齐全、逐字对齐、音节合法、多音字语境读音符合核定表');
}
