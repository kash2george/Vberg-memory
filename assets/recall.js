// One prompt at a time. Ranges refer to occurrences in the original sentence,
// so the two instances of a repeated word can have different scores.
function createRecallSession(words, groups, record){
  const canTestSentence = words.length <= 20 && groups.every(g => g.length <= 4);
  let prompt = null;

  function groupPrompt(index){
    const group = groups[index];
    return {kind:'group', index, start:group[0], end:group[group.length-1]+1, revealed:false};
  }
  function selected(i){
    return !!prompt && i >= prompt.start && i < prompt.end;
  }
  return {
    canTestSentence, selected,
    get prompt(){ return prompt; },
    tapWord(i){
      if(!prompt) prompt = {kind:'word', start:i, end:i+1, revealed:false};
      else if(selected(i)) prompt.revealed = true;
    },
    tapSentence(){
      if(!canTestSentence) return;
      if(!prompt) prompt = groupPrompt(0);
      else if(prompt.kind === 'group') prompt.revealed = true;
    },
    rate(known){
      if(!prompt || !prompt.revealed) return;
      const answer = prompt;
      prompt = answer.kind === 'group' && answer.index+1 < groups.length
        ? groupPrompt(answer.index+1) : null;
      record(answer, known);
    }
  };
}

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

function setupRecall(){
  const toggle = document.getElementById('testMe');
  const targets = document.getElementById('testTargets');
  const sentence = document.getElementById('testSentence');
  const ratings = document.getElementById('ratings');
  const stacked = document.getElementById('stackedWords');
  const knew = document.getElementById('knew');
  const missed = document.getElementById('missed');
  let session, view;

  function enter(){
    clearTimeout(_leaveTimer);
    drag.active = _midDrag.active = false;
    cv.classList.remove('dragging','hovbtn');
    hideTip();
    const id = sentenceId(state.words);
    session = createRecallSession(state.words, getGroupArrays(), (answer, known) => {
      id.then(key => recordRecall(key, answer, known));
    });

    document.body.classList.add('testing');
    const styles = getComputedStyle(document.body);
    const color = name => styles.getPropertyValue('--'+name).trim();
    const tile = {f:color('tile'), s:color('edge'), t:color('text')};
    const cue = {f:color('tile'), s:color('cue'), t:color('cue')};
    function paint({wi,x,y,w,h,fs}, word, active){
      const hidden = active && !session.prompt.revealed;
      drawBox(x,y,w,h,hidden ? '' : word,active ? cue : tile,fs,1,false);
      // Native buttons keep keyboard and touch targets separate from the
      // measured box. These are updated on viewport resize too.
      const button = targets.children[wi];
      button.style.left = x+w/2+'px';
      button.style.top = y+h/2+'px';
      button.style.width = w+'px';
      button.style.height = h+'px';
      button.disabled = !!session.prompt && !hidden;
      button.setAttribute('aria-label', hidden ? 'Reveal '+session.prompt.kind : word);
    }
    view = {
      theme:{sky:color('sky'), hill:color('hill'), ink:color('ink')},
      drawWords(boxes, words){
        // Paint the cue last so it stays visible even on a crowded hill.
        for(const box of boxes) if(!session.selected(box.wi)) paint(box, words[box.wi], false);
        for(const box of boxes) if(session.selected(box.wi)) paint(box, words[box.wi], true);
      }
    };
    state.words.forEach(() => targets.append(document.createElement('button')));
    toggle.setAttribute('aria-pressed','true');
    targets.hidden = sentence.hidden = false;
    update();
  }

  function exit(){
    // Dropping the prompt never records an unfinished answer.
    if(stacked.hidePopover) stacked.hidePopover();
    session = view = null;
    toggle.setAttribute('aria-pressed','false');
    targets.hidden = sentence.hidden = ratings.hidden = true;
    targets.replaceChildren();
    sentence.replaceChildren();
    document.body.classList.remove('testing');
    paintHill();
  }

  function update(){
    const p = session.prompt;
    paintHill(view);
    ratings.hidden = !p || !p.revealed;
    sentence.disabled = !session.canTestSentence || !!p && (p.kind !== 'group' || p.revealed);
    // Preserve the actual text for bidi layout and wrapping. Only the paint
    // changes. The hidden range is also omitted from the accessible name.
    const words = state.words;
    if(!p){
      sentence.textContent = words.join(' ');
      return;
    }
    const range = document.createElement('span');
    range.textContent = words.slice(p.start,p.end).join(' ');
    range.className = p.revealed ? 'revealed' : 'masked';
    if(!p.revealed) range.setAttribute('aria-hidden','true');
    const before = words.slice(0,p.start).join(' ');
    const after = words.slice(p.end).join(' ');
    sentence.replaceChildren(before && before+' ', range, after && ' '+after);
  }

  toggle.addEventListener('click', () => {
    if(session) exit();
    else if(!state.charMode && wordBoxes.length) enter();
  });
  function tapWord(i){
    session.tapWord(i);
    update();
    if(session.prompt.revealed) knew.focus({preventScroll:true});
  }

  // Some existing hills put multiple words in practically the same place.
  // Resolve an ambiguous touch before starting recall, without moving them.
  function pickStackedWord(indices){
    const list = stacked.querySelector('div');
    list.replaceChildren();
    for(const i of indices){
      const button = document.createElement('button');
      button.textContent = state.words[i];
      button.onclick = () => { stacked.hidePopover(); tapWord(i); };
      list.append(button);
    }
    stacked.showPopover();
  }

  targets.addEventListener('click', e => {
    if(e.target === targets) return;
    let i = Array.prototype.indexOf.call(targets.children, e.target);
    if(e.detail && !session.prompt){
      // Enlarged buttons may overlap. Prefer a direct hit, then the
      // closest centre among the padded candidates.
      const {x,y} = canvasXY(e);
      let best = Infinity;
      const hits = [];
      for(const b of wordBoxes){
        const dx = Math.abs(x-b.x-b.w/2), dy = Math.abs(y-b.y-b.h/2);
        if(dx > Math.max(22,b.w/2) || dy > Math.max(22,b.h/2)) continue;
        const direct = dx<=b.w/2 && dy<=b.h/2;
        if(direct) hits.push(b.wi);
        const distance = Math.hypot(dx,dy) + (direct ? 0 : L.CW);
        if(distance <= best){ best = distance; i = b.wi; }
      }
      if(hits.length > 1 && stacked.showPopover) return pickStackedWord(hits);
    }
    tapWord(i);
  });
  sentence.addEventListener('click', () => {
    session.tapSentence();
    update();
    if(session.prompt.revealed) knew.focus({preventScroll:true});
  });
  function rate(known){
    const p = session.prompt;
    session.rate(known);
    update();
    const next = p.kind === 'group' ? sentence : targets.children[p.start];
    next.focus({preventScroll:true});
  }
  knew.addEventListener('click', () => rate(true));
  missed.addEventListener('click', () => rate(false));
  return {get view(){ return view; }};
}

if(typeof module !== 'undefined') module.exports = {createRecallSession, sentenceId, recordRecall};
else window.recall = setupRecall();
