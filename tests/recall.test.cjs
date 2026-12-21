const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {createRecallSession, sentenceId, recordRecall} = require('../assets/recall.js');

function stubStorage(t, store){
  const original = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:store});
  t.after(() => {
    if(original) Object.defineProperty(globalThis,'localStorage',original);
    else delete globalThis.localStorage;
  });
}

test('a word must be revealed before scoring, and a response is counted once', () => {
  const answers = [];
  const s = createRecallSession(['vi','kan','vi'], [[0,1],[2]], (...args) => answers.push(args));
  s.tapWord(2);
  s.tapSentence();
  s.tapWord(0);
  s.rate(true);
  assert.equal(answers.length, 0);
  assert.equal(s.selected(2), true);
  assert.equal(s.selected(0), false);
  s.tapWord(2);
  s.rate(false);
  s.rate(true);
  assert.deepEqual(answers, [[{kind:'word', start:2, end:3, revealed:true}, false]]);
  assert.equal(s.prompt, null);
});

test('the sentence follows existing ranges in logical order, including RTL', () => {
  const words = 'هذا مثال بسيط على ترتيب الكلمات'.split(' ');
  const groups = [[0,1],[2],[3,4,5]];
  const before = JSON.stringify({words,groups});
  const answers = [];
  const s = createRecallSession(words,groups, (p,known) => answers.push([p.start,p.end,known]));
  s.tapSentence();
  for(const [i,group] of groups.entries()){
    assert.deepEqual(words.map((_,j)=>j).filter(s.selected), group);
    assert.equal(s.prompt.revealed, false);
    s.rate(false);
    assert.equal(answers.length, i);
    if(i === 1) s.tapWord(group[0]);
    else s.tapSentence();
    s.rate(i !== 1);
  }
  assert.deepEqual(answers, [[0,2,true],[2,3,false],[3,6,true]]);
  assert.equal(s.prompt, null);
  assert.equal(JSON.stringify({words,groups}), before);
});

test('20 words are allowed, but a group over four disables only sentence testing', () => {
  const words = Array.from({length:20}, (_,i)=>String(i));
  const groups = Array.from({length:5}, (_,i)=>[0,1,2,3].map(n=>4*i+n));
  const s = createRecallSession(words, groups, assert.fail);
  s.tapSentence();
  assert.equal(s.prompt.kind, 'group');
  for(const [input,ranges] of [
    [words.slice(0,7), [[0,1,2,3,4],[5,6]]],
    [words.concat('20'), [...groups,[20]]]
  ]){
    const t = createRecallSession(input, ranges, assert.fail);
    t.tapSentence();
    assert.equal(t.prompt, null);
    t.tapWord(0);
    t.tapWord(0);
    assert.equal(t.prompt.revealed, true);
    // Discarding an unfinished prompt must never invoke the recorder.
  }
});

test('scores distinguish sentences, repeated words and singleton groups across sessions', async t => {
  const db = new Map();
  stubStorage(t, {
    getItem:key=>db.get(key), setItem:(key,value)=>db.set(key,value)
  });
  const words = ['vi','kan','vi'];
  const id = await sentenceId(words);
  assert.ok(id);
  const word = {kind:'word',start:0,end:1};
  recordRecall(id, word, true);
  recordRecall(await sentenceId([...words]), word, false);
  recordRecall(id, {...word, start:2, end:3}, false);
  recordRecall(id, {...word, kind:'group'}, true);
  recordRecall(await sentenceId(['vi','kan','mer']), word, true);
  assert.deepEqual(Array.from(db.values(), v=>JSON.parse(v)), [
    {knew:1,missed:1}, {knew:0,missed:1}, {knew:1,missed:0}, {knew:1,missed:0}
  ]);
  assert.ok([...db.keys()].every(k=>!k.includes('vi kan')));
});

test('damaged or blocked storage cannot interrupt the next prompt', t => {
  const group = {kind:'group',start:0,end:2};
  const store = {};
  stubStorage(t, store);
  for(const value of ['{','null','{"knew":-1,"missed":"bad"}']){
    let result;
    store.getItem = ()=>value;
    store.setItem = (_,v)=>{ result = JSON.parse(v); };
    recordRecall('id',group,true);
    assert.deepEqual(result, {knew:1,missed:0});
  }
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){ throw Error('blocked'); }});
  const s = createRecallSession(['a','b','c'], [[0,1],[2]], (p,v)=>recordRecall('id',p,v));
  s.tapSentence();
  s.tapSentence();
  s.rate(false);
  assert.equal(s.selected(2),true);
});

test('night palette meets AA for text and control outlines', () => {
  const css = readFileSync(require.resolve('../index.html'),'utf8');
  const colors = Object.fromEntries([...css.matchAll(/--(\w+):#(\w{6})/g)].map(([,name,hex])=>{
    const components = hex.match(/../g).map(c=>parseInt(c,16)/255);
    const [r,g,b] = components.map(x=>x<=0.04045 ? x/12.92 : ((x+0.055)/1.055)**2.4);
    return [name,0.2126*r+0.7152*g+0.0722*b];
  }));
  for(const [light,dark,min] of [
    ['text','tile',4.5],['text','sky',4.5],['ink','sky',4.5],['ink','hill',4.5],
    ['cue','tile',4.5],['cue','sky',4.5],['known','sky',4.5],['missed','sky',4.5],
    ['edge','tile',3]
  ]) assert.ok((colors[light]+0.05)/(colors[dark]+0.05)>=min, light+' on '+dark);
});
