'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const planner = require(path.join(require('./match.cjs').skills, 'planner.cjs'));

function boardFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'wgt-base-horizon-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const territories = [
    ['Lookout',1,true,1], ['Home',2,true,0], ['Pass',2,false,0], ['Distant base',2,true,0],
    ['Ford',3,false,0], ['Bridge',3,false,0], ['Keep',3,true,0]
  ].map(([id,owner,base,units]) => ({id,owner,base,units}));
  const board = {match:'horizon',map:'river',round:1,phase:'reinforcement',movement:null,seat:1,
    rules:{rounds:4,movementsPerRound:2,lossRate:1},territories,
    players:[1,2,3].map(seat=>({seat,reinforcements:seat===1?1:6,plunder:0}))};
  const save = (name,x) => fs.writeFileSync(path.join(dir,name),JSON.stringify(x));
  const map={map:board.map,territories:territories.map(t=>t.id),
    connections:[['Home','Pass'],['Pass','Ford'],['Ford','Bridge'],['Bridge','Keep']]};
  function plan(scenario={}, options=[]) {
    save('map.json',map);
    save('board.json',board);
    save('scenario.json',scenario);
    return planner.run('plan',[dir,'--scenario','scenario.json','--width','6','--time-ms','5000',...options]);
  }
  return {board,map,plan};
}

test('an unseeded rival defends its two-move base even when the attacking rival starts with an empty placement site',t=>{
  const {board,plan} = boardFixture(t);
  const r = plan();
  assert.equal(r.search.reason,'completed');
  const threat = r.baseThreats.find(x=>x.defender==='2' && x.attacker==='3');
  assert.deepEqual(threat.approaches,[{territory:'Ford',movesToBase:2}]);
  const defenders = r.forecast[2].orders.filter(([n])=>n==='Home'||n==='Pass');
  assert.equal(defenders.reduce((sum,[,q])=>sum+q,0),6);
  const pinned={label:'explicit forecast',orders:[['Distant base',6]]};
  assert.deepEqual(plan({forecasts:{2:[pinned]}}).forecast[2],pinned);
  board.players[2].reinforcements=0;
  assert.ok(!plan().baseThreats.some(x=>x.defender==='2'&&x.attacker==='3'));
});

test('base reach follows the remaining moves and excludes prohibited approaches',t=>{
  const {board,plan} = boardFixture(t);
  board.phase='movement';board.rules.movementsPerRound=3;
  board.territories.find(t=>t.id==='Ford').units=3;
  board.territories.find(t=>t.id==='Bridge').units=4;
  const threats = spec=>plan(spec).baseThreats.filter(x=>x.base==='Home'&&x.attacker==='3');
  board.movement=1;
  assert.ok(threats()[0].approaches.some(a=>a.territory==='Bridge' && a.movesToBase===3));
  board.movement=2;
  assert.deepEqual(threats()[0].approaches,[{territory:'Ford',movesToBase:2}]);
  assert.equal(threats({avoid:[{player:3,throughRound:1,territories:['Pass']}]}).length,0);
  board.movement=3;
  assert.equal(threats().length,0);
});

test('a rival can counterattack a supply link only when losing it isolates the launching territory',t=>{
  const {board,map,plan} = boardFixture(t);
  board.territories.push({id:'Watch',owner:2,base:false,units:1});
  map.territories.push('Watch');
  map.connections.push(['Pass','Watch'],['Watch','Bridge']);
  const link=()=>plan().baseThreats.find(r=>r.base==='Home'&&r.attacker==='3').supplyLinks;
  assert.deepEqual(link(),['Bridge']);
  map.connections.push(['Ford','Keep']);
  assert.deepEqual(link(),[]);
});

test('equal reserves are compared at the base, both arms of a fork, and a supply-cut staging site',t=>{
  const {board,map,plan}=boardFixture(t);
  for (const n of ['Fork','Watch']){
    board.territories.push({id:n,owner:2,base:false,units:0});
    map.territories.push(n);
  }
  map.connections.push(['Home','Fork'],['Ford','Fork'],['Pass','Watch'],['Watch','Bridge']);
  for (const lossRate of [0,0.5,1]) {
    board.rules.lossRate=lossRate;
    const result=plan({},['--show-line']);
    const cases=result.baseDefenseComparisons[2].filter(c=>c.exposedBases===0);
    for (const site of ['Home','Pass','Fork','Watch']) {
      assert.ok(cases.some(c=>c.orders.length===1 && c.orders[0][0]===site && c.orders[0][1]===6),site);
    }
    map.connections.reverse();
  }
});

test('a new garrison on one fork leaves the other visible route open',t=>{
  const {board,map,plan}=boardFixture(t);
  // A long friendly detour supplies both forward posts. Neither can rally to
  // the only base in time if the attack uses the opposite neutral pass.
  board.rules.movementsPerRound=3;
  board.territories=board.territories.filter(c=>c.id!=='Pass');
  board.territories.find(c=>c.id==='Distant base').base=false;
  for(const id of ['Annex','Depot'])board.territories.push({id,owner:2,base:false,units:0});
  map.connections=[['Ford','Bridge'],['Bridge','Keep'],['Distant base','Annex'],['Annex','Depot'],['Depot','Home']];
  for(const side of ['West','East']){
    const pass='Neutral '+side;
    board.territories.push({id:side,owner:2,base:false,units:0},{id:pass,owner:null,base:false,units:0});
    map.connections.push(['Ford',side],[side,pass],[pass,'Home'],[side,'Distant base']);
  }
  map.territories=board.territories.map(c=>c.id);
  for(const reverse of [false,true]){
    if(reverse) map.connections.reverse();
    const r=plan({},['--show-line','--width','12']);
    const cases=r.baseDefenseComparisons[2];
    for(const side of ['West','East']){
      const garrison=cases.find(c=>c.orders.length===1 && c.orders[0][0]===side && c.orders[0][1]===6);
      assert.ok(garrison,side);
      assert.ok(garrison.exposedBases>=1,side);
    }
  }
});
