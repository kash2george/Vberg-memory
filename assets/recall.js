/* ── answer checker ──────────────────────────────────── */

// The words of a text, without the punctuation around them. Letters keep
// their case for display; å, ä, ö and Arabic letters stay distinct letters.
// NFKC also joins split accents and undoes the ligatures of PDF copies.
function answerWords(text){
  return text.replace(/[’‘ʼ´`]/g,"'").normalize('NFKC').split(/\s+/)
    .map(w => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu,''))
    .filter(Boolean);
}

// Levenshtein alignment. Returns the total cost and [expected, typed] pairs;
// a pair with one side undefined is something missing or something extra.
function alignEdits(expected, typed, size, change){
  const cost = [[0]], via = [[]];
  for(let i=1; i<=expected.length; i++){ cost[i] = [cost[i-1][0]+size(expected[i-1])]; via[i] = ['missing']; }
  for(let j=1; j<=typed.length; j++){ cost[0][j] = cost[0][j-1]+size(typed[j-1]); via[0][j] = 'extra'; }
  for(let i=1; i<=expected.length; i++) for(let j=1; j<=typed.length; j++){
    const pair = cost[i-1][j-1]+change(expected[i-1],typed[j-1]);
    const missing = cost[i-1][j]+size(expected[i-1]);
    const extra = cost[i][j-1]+size(typed[j-1]);
    const best = cost[i][j] = Math.min(pair,missing,extra);
    via[i][j] = best === pair ? 'pair' : best === missing ? 'missing' : 'extra';
  }
  const pairs = [];
  for(let i=expected.length, j=typed.length; i || j;){
    const step = via[i][j];
    pairs.unshift([step === 'extra' ? undefined : expected[--i], step === 'missing' ? undefined : typed[--j]]);
  }
  return {cost:cost[expected.length][typed.length], pairs};
}

function alignLetters(expected, typed){
  return alignEdits(Array.from(expected), Array.from(typed), () => 1,
    (a,b) => a.toLowerCase() === b.toLowerCase() ? 0 : 1);
}

// Words are aligned before letters, so one forgotten word does not turn the
// rest of a group red. Each word becomes runs of ok / wrong / missing letters.
function markAnswer(expected, typed){
  const {cost, pairs} = alignEdits(answerWords(expected), answerWords(typed),
    w => Array.from(w).length, (a,b) => alignLetters(a,b).cost);
  const words = pairs.map(([want='', got='']) => {
    const runs = [];
    for(const [a,b] of alignLetters(want,got).pairs){
      const mark = b === undefined ? 'missing' : a !== undefined && a.toLowerCase() === b.toLowerCase() ? 'ok' : 'wrong';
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
  // A lone "/" or "–" has nothing to type.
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

function setupRecall(){
  const el = id => document.getElementById(id);
  const toggle = el('testMe'), menu = el('testMenu');
  const wordMode = el('testWord'), sentenceMode = el('testGroups');
  const targets = el('testTargets'), stacked = el('stackedWords');
  const sentence = el('testSentence'), check = el('answerCheck');
  const input = el('inp'), showMe = el('showMe');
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

if(typeof module !== 'undefined') module.exports = {answerWords, markAnswer, createRecallSession, sentenceId, recordRecall};
else window.recall = setupRecall();
