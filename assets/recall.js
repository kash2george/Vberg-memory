/* ── answer checker ──────────────────────────────────── */

// Sentence punctuation, quotes, brackets and invisible direction marks. Signs
// such as + - # % carry meaning (C++, -5, 50%) and stay part of the word.
const EDGE = '[.,;:!?¡¿،؛؟۔"\'\\p{Pi}\\p{Pf}\\p{Ps}\\p{Pe}\\p{Cf}]+';
const EDGES = new RegExp('^'+EDGE+'|'+EDGE+'$','gu');
// A lone dash, slash, bullet, arrow or emoji is not something to type.
const TYPEABLE = /[\p{L}\p{N}\p{Sc}+=<>#%&@*]/u;

// The words of a text, without the punctuation around them. Letters keep
// their case for display; å, ä, ö and Arabic letters stay distinct letters.
// NFKC also joins split accents and undoes the ligatures of PDF copies.
function answerWords(text){
  return text.replace(/[’‘ʼ´`]/g,"'").normalize('NFKC').replace(/[‐‑‒–—−]/g,'-').split(/\s+/)
    .map(w => w.replace(EDGES,''))
    .filter(w => TYPEABLE.test(w));
}

const sameLetter = (a,b) => a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

// Levenshtein alignment. Returns the distance and [expected, typed] pairs;
// a pair with one side undefined is a missing or an extra letter.
function alignLetters(expected, typed){
  const want = Array.from(expected), got = Array.from(typed);
  const cost = Array.from({length:want.length+1}, (_,i) => [i]);
  for(let j=1; j<=got.length; j++) cost[0][j] = j;
  const change = (i,j) => cost[i-1][j-1] + (sameLetter(want[i-1],got[j-1]) ? 0 : 1);
  for(let i=1; i<=want.length; i++) for(let j=1; j<=got.length; j++)
    cost[i][j] = Math.min(change(i,j), cost[i-1][j]+1, cost[i][j-1]+1);
  const pairs = [];
  for(let i=want.length, j=got.length; i || j;){
    if(i && j && cost[i][j] === change(i,j)) pairs.unshift([want[--i],got[--j]]);
    else if(i && cost[i][j] === cost[i-1][j]+1) pairs.unshift([want[--i],undefined]);
    else pairs.unshift([undefined,got[--j]]);
  }
  return {cost:cost[want.length][got.length], pairs};
}

// Words are aligned before letters, so one forgotten word does not turn the
// rest of a group red. Up to four words may also match one, with the spaces
// between them counted as letters: "vikan" for "vi kan" is a single mistake.
const WORD_STEPS = [[1,1],[1,0],[0,1],[2,1],[1,2],[3,1],[1,3],[4,1],[1,4]];
function alignWords(want, got){
  const best = Array.from({length:want.length+1}, () => []);
  for(let i=0; i<=want.length; i++) for(let j=0; j<=got.length; j++){
    if(!i && !j){ best[0][0] = {cost:0}; continue; }
    for(const [di,dj] of WORD_STEPS){
      if(di > i || dj > j) continue;
      const part = alignLetters(want.slice(i-di,i).join(' '), got.slice(j-dj,j).join(' '));
      const from = best[i-di][j-dj], cost = from.cost+part.cost;
      if(!best[i][j] || cost < best[i][j].cost) best[i][j] = {cost, from, pairs:part.pairs};
    }
  }
  const end = best[want.length][got.length], parts = [];
  for(let step=end; step.from; step=step.from) parts.unshift(step.pairs);
  return {cost:end.cost, parts};
}

// Each part of the answer becomes runs of ok / wrong / missing letters.
function markAnswer(expected, typed){
  const {cost, parts} = alignWords(answerWords(expected), answerWords(typed));
  const words = parts.map(pairs => {
    const runs = [];
    for(const [a,b] of pairs){
      const mark = b === undefined ? 'missing' : sameLetter(a,b) ? 'ok' : 'wrong';
      const text = b === undefined ? '_' : b;
      const last = runs[runs.length-1];
      if(last && last.mark === mark) last.text += text;
      else runs.push({mark, text});
    }
    return runs;
  });
  return {distance:cost, correct:cost === 0, almost:cost === 1, words};
}

/* ── test session ────────────────────────────────────── */

// One prompt at a time. Ranges refer to occurrences in the original sentence,
// so the two instances of a repeated word can have different scores.
function createRecallSession(words, groups, record){
  const canTestSentence = words.length <= 20 && groups.every(g => g.length <= 4);
  const testable = i => answerWords(words[i]).length > 0;
  let mode = null, prompt = null, marks = [];

  function groupPrompt(index){
    while(index < groups.length && !groups[index].some(testable)) index++;
    const group = groups[index];
    return group ? {kind:'group', index, start:group[0], end:group[group.length-1]+1, missed:false} : null;
  }
  function selected(i){
    return !!prompt && i >= prompt.start && i < prompt.end;
  }
  function finish(mark){
    marks.fill(mark, prompt.start, prompt.end);
    prompt = prompt.kind === 'group' ? groupPrompt(prompt.index+1) : null;
  }
  return {
    canTestSentence, testable, selected,
    get mode(){ return mode; },
    get prompt(){ return prompt; },
    mark: i => marks[i],
    start(kind){
      if(kind === 'sentence' && !canTestSentence) return;
      mode = kind;
      marks = Array(words.length).fill(null);
      prompt = kind === 'sentence' ? groupPrompt(0) : null;
    },
    pickWord(i){
      if(mode !== 'word' || selected(i) || !testable(i)) return;
      marks[i] = null;
      prompt = {kind:'word', start:i, end:i+1, missed:false};
    },
    // Only the first try is scored. A blank line is not a try.
    submit(text){
      if(!prompt || !text.trim()) return null;
      const answer = prompt;
      const result = markAnswer(words.slice(answer.start,answer.end).join(' '), text);
      const firstTry = !answer.missed;
      if(result.correct) finish('known');
      else answer.missed = true;
      if(firstTry) record(answer, result.correct);
      return result;
    },
    showMe(){ if(prompt && prompt.missed) finish('missed'); }
  };
}

/* ── results, on this device only ────────────────────── */

// Derive the key once, without putting the presentation text in localStorage.
async function sentenceId(words){
  try {
    const bytes = new TextEncoder().encode(words.join(' '));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
  } catch { return null; }
}

function recordRecall(id, {kind, start, end}, known){
  if(!id) return;
  const key = 'vberg.recall.v1:' + [id,kind,start,end].join(':');
  let counts;
  try { counts = JSON.parse(localStorage.getItem(key)); } catch {}
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  if(!counts || !valid(counts.knew) || !valid(counts.missed)) counts = {knew:0, missed:0};
  counts[known ? 'knew' : 'missed']++;
  try { localStorage.setItem(key, JSON.stringify(counts)); } catch {}
}

/* ── page ────────────────────────────────────────────── */

// How much of the page a phone keyboard covers from below, and what is left.
// Android shrinks the page itself (covered = 0); iOS only the visual viewport.
// A pinch zoom also shrinks that viewport, but it is not a keyboard.
function visibleArea(pageHeight, vv){
  if(!vv || vv.scale > 1.01) return {covered:0, height:pageHeight};
  return {covered:Math.max(0, Math.round(pageHeight-vv.offsetTop-vv.height)), height:Math.round(vv.height)};
}

function setupRecall(){
  const el = id => document.getElementById(id);
  const toggle = el('testMe'), menu = el('testMenu');
  const wordMode = el('testWord'), sentenceMode = el('testGroups');
  const targets = el('testTargets'), stacked = el('stackedWords');
  const sentence = el('testSentence'), check = el('answerCheck');
  const input = el('inp'), showMe = el('showMe'), bottom = el('bottom');
  let session, view, borrowed;

  for(const button of document.querySelectorAll('.round')){
    button.addEventListener('pointermove', e => {
      if(e.pointerType === 'mouse') showTip(button.getAttribute('aria-label'), e.clientX, e.clientY);
    });
    button.addEventListener('pointerleave', hideTip);
    button.addEventListener('click', hideTip);
  }

  function openMenu(open){
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', open);
  }

  // The test borrows the normal input line and gives it back on exit.
  // Without autocorrect off, a phone would repair the typo before the check.
  function borrowInput(){
    const attrs = {
      placeholder:'Type it, Enter to check', autocorrect:'off', autocapitalize:'off',
      dir:getComputedStyle(sentence).direction
    };
    borrowed = {value:input.value, attrs:Object.keys(attrs).map(name => [name,input.getAttribute(name)])};
    for(const name in attrs) input.setAttribute(name, attrs[name]);
    input.value = '';
  }
  function returnInput(){
    input.value = borrowed.value;
    for(const [name,value] of borrowed.attrs){
      if(value === null) input.removeAttribute(name);
      else input.setAttribute(name, value);
    }
  }

  // Keep the answer line and "show me" above the keyboard, and the hidden part
  // of a long sentence in view inside what is left.
  function fitAnswer(){
    if(!session || !session.prompt) return;
    const {covered, height} = visibleArea(document.documentElement.clientHeight, window.visualViewport);
    bottom.style.setProperty('--covered', covered+'px');
    bottom.style.setProperty('--visible', height+'px');
    sentence.parentNode.scrollTop = sentence.querySelector('.masked').offsetTop;
  }
  window.addEventListener('resize', fitAnswer);
  if(window.visualViewport) for(const type of ['resize','scroll']) visualViewport.addEventListener(type, fitAnswer);

  function enter(){
    clearTimeout(_leaveTimer);
    drag.active = _midDrag.active = false;
    cv.classList.remove('dragging','hovbtn');
    const id = sentenceId(state.words);
    session = createRecallSession(state.words, getGroupArrays(), (answer, known) => {
      id.then(key => recordRecall(key, answer, known));
    });

    document.body.classList.add('testing');
    const styles = getComputedStyle(document.body);
    const color = name => styles.getPropertyValue('--'+name).trim();
    const box = (edge, text) => ({f:color('tile'), s:color(edge), t:color(text)});
    const tile = box('edge','text'), cue = box('cue','cue');
    const marked = {known:box('known','known'), missed:box('missed','missed')};
    function paint({wi,x,y,w,h,fs}, word){
      const hidden = session.selected(wi);
      drawBox(x,y,w,h,hidden ? '' : word,hidden ? cue : marked[session.mark(wi)] || tile,fs,1,false);
      // Native buttons keep keyboard and touch targets separate from the
      // measured box. They scale with the canvas if a scrollbar appears.
      const button = targets.children[wi];
      button.style.left = (x+w/2)/L.CW*100+'%';
      button.style.top = (y+h/2)/L.CH*100+'%';
      button.style.width = w+'px';
      button.style.height = h+'px';
      button.disabled = session.mode !== 'word' || !session.testable(wi);
      button.setAttribute('aria-label', hidden ? 'Hidden word' : word);
    }
    view = {
      theme:{sky:color('sky'), hill:color('hill'), ink:color('ink')},
      drawWords(boxes, words){
        // Paint the empty boxes last so they stay visible on a crowded hill.
        for(const b of boxes) if(!session.selected(b.wi)) paint(b, words[b.wi]);
        for(const b of boxes) if(session.selected(b.wi)) paint(b, words[b.wi]);
      }
    };
    state.words.forEach(() => targets.append(document.createElement('button')));
    toggle.setAttribute('aria-pressed','true');
    sentenceMode.disabled = !session.canTestSentence;
    targets.hidden = sentence.hidden = check.hidden = false;
    update();
    borrowInput();
    openMenu(true);
  }

  function exit(){
    // An answer that was never tried is dropped without a score.
    if(stacked.hidePopover) stacked.hidePopover();
    toggle.focus({preventScroll:true});
    openMenu(false);
    returnInput();
    session = view = null;
    toggle.setAttribute('aria-pressed','false');
    targets.hidden = sentence.hidden = check.hidden = showMe.hidden = true;
    targets.replaceChildren();
    sentence.replaceChildren();
    check.replaceChildren();
    document.body.classList.remove('testing','answering');
    bottom.style.removeProperty('--covered');
    bottom.style.removeProperty('--visible');
    paintHill();
  }

  function span(className, text){
    const s = document.createElement('span');
    s.className = className;
    s.textContent = text;
    return s;
  }

  function update(){
    paintHill(view);
    document.body.classList.toggle('answering', !!session.prompt);
    showMe.hidden = !session.prompt || !session.prompt.missed;
    wordMode.setAttribute('aria-pressed', session.mode === 'word');
    sentenceMode.setAttribute('aria-pressed', session.mode === 'sentence');

    // Preserve the actual text for bidi layout and wrapping. Only the paint
    // changes. The hidden range is also omitted from the accessible name.
    sentence.replaceChildren();
    const look = i => session.selected(i) ? 'masked' : session.mark(i) || '';
    for(let i=0; i<state.words.length;){
      const start = i, className = look(i);
      while(i < state.words.length && look(i) === className) i++;
      const run = span(className, state.words.slice(start,i).join(' '));
      if(className === 'masked') run.setAttribute('aria-hidden','true');
      if(start) sentence.append(' ');
      sentence.append(run);
    }
    fitAnswer();
  }

  // Ask for the current prompt, if there is one, with an empty line.
  function ask(){
    input.value = '';
    update();
    if(session.prompt) input.focus();
  }

  function showResult(result){
    check.replaceChildren();
    if(!result) return;
    if(result.correct){ check.append(span('known','✓')); return; }
    const typed = span('typed','');
    typed.dir = input.dir;
    result.words.forEach((runs,i) => {
      if(i) typed.append(' ');
      for(const {mark,text} of runs) typed.append(span(mark,text));
    });
    check.append(typed);
    if(result.almost) check.append(span('almost','almost'));
  }

  // Leave the finished word or sentence in view, ready for the next choice.
  function finished(p){
    if(!session.prompt) (p.kind === 'word' ? targets.children[p.start] : toggle).focus();
  }
  function submit(){
    const p = session.prompt;
    const result = session.submit(input.value);
    if(!result) return;
    showResult(result);
    if(result.correct){ ask(); finished(p); }
    else update();
  }
  showMe.addEventListener('click', () => {
    const p = session.prompt;
    session.showMe();
    showResult(null);
    ask();
    finished(p);
  });

  toggle.addEventListener('click', () => {
    if(!session){
      if(!state.charMode && wordBoxes.length) enter();
    }
    else if(menu.hidden) openMenu(true);
    else if(session.mode) openMenu(false);
    else exit();
  });
  function start(kind){
    session.start(kind);
    openMenu(false);
    showResult(null);
    ask();
    if(kind === 'word') targets.children[0].focus({preventScroll:true});
  }
  wordMode.addEventListener('click', () => start('word'));
  sentenceMode.addEventListener('click', () => start('sentence'));
  el('testExit').addEventListener('click', exit);

  function pickWord(i){
    // Tapping the empty box again only brings the keyboard back.
    if(session.selected(i)){ input.focus(); return; }
    session.pickWord(i);
    showResult(null);
    ask();
  }

  // Some existing hills put multiple words in practically the same place.
  // Resolve an ambiguous touch before starting recall, without moving them.
  function pickStackedWord(indices){
    const list = stacked.querySelector('div');
    list.replaceChildren();
    for(const i of indices){
      const button = document.createElement('button');
      button.textContent = state.words[i];
      button.onclick = () => { stacked.hidePopover(); pickWord(i); };
      list.append(button);
    }
    stacked.showPopover();
  }

  targets.addEventListener('click', e => {
    if(e.target === targets) return;
    let i = Array.prototype.indexOf.call(targets.children, e.target);
    if(e.detail){
      // Enlarged buttons may overlap. Prefer a direct hit, then the
      // closest centre among the padded candidates.
      const {x,y} = canvasXY(e);
      let best = Infinity;
      const hits = [];
      for(const b of wordBoxes){
        if(!session.testable(b.wi)) continue;
        const dx = Math.abs(x-b.x-b.w/2), dy = Math.abs(y-b.y-b.h/2);
        if(dx > Math.max(22,b.w/2) || dy > Math.max(22,b.h/2)) continue;
        const direct = dx<=b.w/2 && dy<=b.h/2;
        if(direct) hits.push(b.wi);
        const distance = Math.hypot(dx,dy) + (direct ? 0 : L.CW);
        if(distance <= best){ best = distance; i = b.wi; }
      }
      // The picker must never spell out the word that is hidden right now.
      const hidden = hits.find(session.selected);
      if(hidden !== undefined) i = hidden;
      else if(hits.length > 1 && stacked.showPopover) return pickStackedWord(hits);
    }
    pickWord(i);
  });
  return {get view(){ return view; }, submit};
}

if(typeof module !== 'undefined') module.exports = {answerWords, markAnswer, visibleArea, createRecallSession, sentenceId, recordRecall};
else window.recall = setupRecall();
