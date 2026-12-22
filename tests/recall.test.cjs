const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {answerWords, markAnswer, visibleArea, createRecallSession, sentenceId, recordRecall} = require('../assets/recall.js');

function stubStorage(t, store){
  const original = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:store});
  t.after(() => {
    if(original) Object.defineProperty(globalThis,'localStorage',original);
    else delete globalThis.localStorage;
  });
}

// [x] = wrong or extra letter, _ = missing letter.
function marks(expected, typed){
  return markAnswer(expected, typed).words.map(runs => runs.map(({mark,text}) =>
    mark === 'wrong' ? '['+text+']' : text).join('')).join(' ');
}

test('case, surrounding punctuation and extra spaces are ignored', () => {
  for(const [expected,typed] of [
    ['Risk','risk'], ['hot.','hot'], ['«Hot»,','  HOT!  '], ['och hjälper oss.','Och  hjälper   oss'],
    ['a\u030Angra','ångra'], ['don’t',"don't"], ['مرحبا؟','مرحبا'], ['TCP/IP','tcp/ip'],
    ['risk / hot','risk hot'], ['e\uFB03cient','efficient']
  ]) assert.equal(markAnswer(expected,typed).correct, true, expected+' = '+typed);
  assert.deepEqual(answerWords(' / “Risk”, – '), ['Risk']);
});

test('only sentence punctuation is stripped: + - # % are part of the word', () => {
  for(const [expected,typed] of [['C++','C'],['C#','C'],['-5','5'],['50%','50']]){
    assert.equal(markAnswer(expected,typed).correct, false, expected+' is not '+typed);
    assert.equal(markAnswer(expected,expected.toLowerCase()).correct, true);
  }
  assert.equal(markAnswer('-5','+5').almost, true);
  assert.equal(marks('+5','-5'), '[-]5');
  assert.equal(marks('C++','C'), 'C__');
  for(const [expected,typed] of [
    ['(C++),','c++'], ['“-5”.','-5'], ['\u22125','-5'], ['[50%]!','50%'], ['…hot؟','hot'], ['\u200Fمرحبا،','مرحبا']
  ]) assert.equal(markAnswer(expected,typed).correct, true, expected+' = '+typed);
  assert.deepEqual(answerWords('a + b – c / d → 🙂'), ['a','+','b','c','d']);

  const answers = [];
  const s = createRecallSession(['We','learn','C++'], [[0],[1],[2]], (_,known) => answers.push(known));
  s.start('word');
  s.pickWord(2);
  s.submit('C');
  assert.deepEqual(answers, [false]);
});

test('a missing or extra space is one mistake', () => {
  for(const [expected,typed,shown] of [
    ['vi kan','vikan','vi_kan'], ['risk','ris k','ris[ ]k'],
    ['vi kan testa','vi kantesta','vi kan_testa'], ['هذا مثال','هذامثال','هذا_مثال']
  ]){
    const result = markAnswer(expected,typed);
    assert.deepEqual([result.distance,result.almost],[1,true],typed);
    assert.equal(marks(expected,typed), shown);
  }
  assert.equal(markAnswer('vi kan','vikon').distance, 2, 'a space and a letter');
  assert.equal(markAnswer('vi kan testa nu','vikantestanu').distance, 3);
});

test('the answer panel is lifted by what the phone keyboard covers', () => {
  const vv = (height,offsetTop=0,scale=1) => ({height,offsetTop,scale});
  assert.deepEqual(visibleArea(375,vv(375)), {covered:0,height:375});       // no keyboard
  assert.deepEqual(visibleArea(150,vv(150)), {covered:0,height:150});       // Android: page shrinks
  assert.deepEqual(visibleArea(375,vv(150)), {covered:225,height:150});     // iOS: only the visual viewport
  assert.deepEqual(visibleArea(375,vv(150,100)), {covered:125,height:150}); // iOS, scrolled to the input
  assert.deepEqual(visibleArea(375,vv(180,40,2)), {covered:0,height:375});  // pinch zoom
  assert.deepEqual(visibleArea(375,undefined), {covered:0,height:375});
});

test('Swedish and Arabic letters are real letters, and one edit is almost', () => {
  for(const [expected,typed,shown] of [
    ['hjälper','hjalper','hj[a]lper'],   // changed
    ['hjälper','hjäper','hjä_per'],      // missing
    ['hot','hoot','h[o]ot'],             // extra
    ['för','for','f[o]r'], ['på','pa','p[a]'],
    ['الكلمات','الكلمت','الكلم_ت'], ['مدرسة','مدرسه','مدرس[ه]']
  ]){
    const result = markAnswer(expected,typed);
    assert.deepEqual([result.distance,result.almost,result.correct],[1,true,false],typed);
    assert.equal(marks(expected,typed), shown);
  }
  const two = markAnswer('risk','riks');
  assert.deepEqual([two.distance,two.almost],[2,false]);
  assert.equal(marks('Risk','RiSx'), 'RiS[x]');
  assert.equal(marks('risk','?'), '____');
});

test('a group is checked word by word', () => {
  assert.equal(marks('reviews the plan','reviews plan'), 'reviews ___ plan');
  assert.equal(marks('reviews the plan','reviews all the plan'), 'reviews [all] the plan');
  assert.equal(marks('och hjälper oss','och hjalper oss'), 'och hj[a]lper oss');
  assert.equal(markAnswer('och hjälper oss','och hjalper oss').almost, true);
  assert.equal(markAnswer('vi kan','kan vi').correct, false);
});

test('only the first try is scored, and a miss can still be corrected', () => {
  const answers = [];
  const s = createRecallSession(['vi','kan','vi'], [[0,1],[2]], (p,known) => answers.push([p.kind,p.start,p.end,known]));
  s.pickWord(2);
  assert.equal(s.prompt, null, 'nothing is hidden before Word is chosen');
  s.start('word');
  s.pickWord(2);
  assert.equal(s.selected(2), true);
  assert.equal(s.selected(0), false);
  assert.equal(s.submit('  '), null);
  s.showMe();
  assert.equal(s.selected(2), true, 'show me needs a wrong answer first');
  assert.equal(s.submit('v').almost, true);
  s.submit('x');
  assert.equal(s.submit('Vi').correct, true);
  assert.equal(s.submit('Vi'), null);
  assert.deepEqual(answers, [['word',2,3,false]]);
  assert.deepEqual([s.mark(0),s.mark(2),s.prompt], [null,'known',null]);

  s.pickWord(0);
  s.pickWord(1);                       // changed my mind: no score for 0
  s.submit('kan');
  assert.deepEqual(answers.slice(1), [['word',1,2,true]]);
  s.pickWord(0);
  s.submit('nej');
  s.showMe();
  assert.deepEqual([s.mark(0),s.prompt], ['missed',null]);
});

test('the sentence follows existing ranges in logical order, including RTL', () => {
  const words = 'هذا مثال بسيط على ترتيب الكلمات'.split(' ');
  const groups = [[0,1],[2],[3,4,5]];
  const before = JSON.stringify({words,groups});
  const answers = [];
  const s = createRecallSession(words,groups, (p,known) => answers.push([p.start,p.end,known]));
  s.start('sentence');
  for(const [i,group] of groups.entries()){
    assert.deepEqual(words.map((_,j)=>j).filter(s.selected), group);
    s.pickWord(5);
    assert.equal(s.prompt.kind, 'group');
    if(i === 1){ s.submit('خطأ'); s.showMe(); }
    else s.submit(group.map(j=>words[j]).join(' '));
  }
  assert.deepEqual(answers, [[0,2,true],[2,3,false],[3,6,true]]);
  assert.deepEqual(words.map((_,i)=>s.mark(i)), ['known','known','missed','known','known','known']);
  assert.equal(s.prompt, null);
  assert.equal(JSON.stringify({words,groups}), before);
});

test('20 words are allowed, but a group over four disables only sentence testing', () => {
  const words = Array.from({length:20}, (_,i)=>String(i));
  const groups = Array.from({length:5}, (_,i)=>[0,1,2,3].map(n=>4*i+n));
  const s = createRecallSession(words, groups, assert.fail);
  s.start('sentence');
  assert.equal(s.prompt.kind, 'group');
  for(const [input,ranges] of [
    [words.slice(0,7), [[0,1,2,3,4],[5,6]]],
    [words.concat('20'), [...groups,[20]]]
  ]){
    const answers = [];
    const t = createRecallSession(input, ranges, (_,known) => answers.push(known));
    t.start('sentence');
    assert.equal(t.prompt, null);
    t.start('word');
    t.pickWord(0);
    t.submit('0');
    assert.deepEqual(answers, [true]);
  }
});

test('punctuation on its own is never the thing to type', () => {
  const s = createRecallSession(['/','risk','/','hot'], [[0],[1,2],[3]], ()=>{});
  s.start('word');
  s.pickWord(0);
  assert.equal(s.prompt, null);
  s.start('sentence');
  assert.equal(s.prompt.start, 1);
  assert.equal(s.submit('risk').correct, true);
  assert.equal(s.prompt.start, 3);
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
  s.start('sentence');
  s.submit('a b');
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
    ['cue','tile',4.5],['cue','sky',4.5],['known','sky',4.5],['known','tile',4.5],['missed','sky',4.5],['missed','tile',4.5],['ink','tile',4.5],
    ['edge','tile',3]
  ]) assert.ok((colors[light]+0.05)/(colors[dark]+0.05)>=min, light+' on '+dark);
});
