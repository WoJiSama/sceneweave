import { attachTokenKit, collectTokenSegment, insertTokenSegment, shellSurfacePoint, tokenSchema } from '@sceneweave/core'
import { blockSegmentKit } from './block-burrower.js'
import type { TokenDesign, TokenForm, TokenKit, TokenPaint, TokenPart, TokenShellSection, TokenVector } from '@sceneweave/core'
import { drum, flesh, node, oval, relief, sweep } from './sculpt.js'
import { cavernKits } from './cavern.js'

type Sections = NonNullable<TokenForm['sections']>
const kit = (part: TokenPart): TokenKit => ({ name: part.name, parts: [part] })
const shell = (at: TokenVector, radii: TokenVector, sections: Sections, paint: TokenPaint = 'shell'): TokenForm =>
  ({ shape: 'shell', paint, at, radii, sections })
function onPlate(section: TokenShellSection, across: number, at: TokenVector, radii: TokenVector): TokenVector {
  return shellSurfacePoint(section,across).map((v,i) => Math.round(at[i] + v*radii[i])) as TokenVector
}

const tergite: Sections = [
  [-99,93,-39,72,-65],[-89,104,-42,83,-59],[-61,103,-38,100,-47],[-12,98,-29,118,-36],
  [37,89,-22,115,-24],[72,77,-12,92,-13],[95,61,0,59,-4],
]
const headShield: Sections = [
  [-104,94,-44,53,-69],[-86,106,-40,78,-62],[-55,101,-29,101,-46],[-9,90,-12,109,-29],
  [38,75,-18,88,-22],[73,53,-22,59,-11],[101,30,-24,27,-4],[112,9,-24,-7,0],
]
function plate(width: number) {
  const wide = shell([0,45,0],[width,129,146],tergite)
  wide.control = '甲片宽度'
  const forms = [wide]
  for (const s of [-1,1]) {
    const x = Math.round(width*.84)
    forms.push(sweep('shell',[[s*(x-12),57,-86],[s*x,44,-119],[s*(x+11),25,-151],[s*(x+14),14,-187]],[74,98,61,3],23,13))
  }
  return node('plate',null,'叠岩背甲','gear',[0,0,0],forms)
}

function leg(side: number, width: number, sweepBack: number): TokenPart {
  const p = (x: number, y: number, z: number): TokenVector => [side*x,y,z]
  const limb = node(side > 0 ? 'leg-l' : 'leg-r','segment',side > 0 ? '左步足' : '右步足','leg',p(Math.round(width*.63),-5,sweepBack),[
    sweep('skin',[p(0,0,0),p(38,10,-6),p(82,19,-13),p(110,8,-18)],[105,112,98,63],28,23),
    sweep('shell',[p(84,18,-14),p(112,10,-18),p(132,-15,-26),p(146,-57,-37),p(148,-75,-39)],[62,110,94,73,48],22,17),
    sweep('leather',[p(146,-65,-38),p(153,-87,-39),p(168,-124,-26),p(178,-151,-4),p(181,-164,8)],[89,105,73,48,39],15,11),
    sweep('bone',[p(176,-151,-4),p(183,-168,9),p(203,-175,30),p(212,-175,44)],[73,91,43,3],11,8),
    sweep('bone',[p(164,-122,-26),p(177,-138,-34),p(182,-146,-37)],[53,61,3],8),
  ])
  limb.rotation[1] = Math.round(-side*sweepBack*.9)
  return limb
}

function segmentKit(name = '覆甲体节', width = 274, armored = true, stride = 224, footOffset = 0): TokenKit {
  const joint = node('segment',null,name,'segment',[0,0,stride],[
    flesh([0,0,0],[Math.round(width*.85),104,149],undefined,.17),
    ...[56,82,108].map((z,i) => oval('skin',[0,3,z],[Math.round(width*(.84-i*.033)),97-i*4,52])),
  ],78)
  const parts = [joint]
  if (armored) parts.push({...plate(width), parent:'segment'})
  parts.push(leg(1,width,footOffset),leg(-1,width,-footOffset))
  return {name,parts}
}

const tail = node('tail',null,'尾扇','tail',[0,-6,-80],[
  flesh([0,0,-30],[138,62,116]),
  shell([0,26,-22],[177,75,145],[[-104,12,-28,16,-15],[-83,48,-39,62,-29],[-27,90,-40,94,-42],
    [19,100,-31,101,-30],[65,87,-11,90,-16],[92,69,1,61,-5]]),
  ...[-1,1].map(s => sweep('shell',[[s*95,7,-63],[s*119,-3,-126],[s*106,-28,-188],[s*82,-41,-230]],[100,83,42,3],26,15)),
])

const spur = node('spur',null,'岩锥角','detail',[0,0,0],[
  sweep('shell',[[0,-7,-6],[0,21,1],[-2,47,7],[-3,65,6]],[113,102,89,74],32,36),
  sweep('bone',[[-2,42,7],[-3,62,7],[-6,88,1],[-11,123,-21],[-16,159,-53]],[91,98,74,40,3],27,29),
])
spur.kitFamily = 'spur'
const fork = node('fork',null,'分叉棘','detail',[0,0,0],[
  sweep('bone',[[0,-6,0],[0,27,-2],[-2,66,-19],[-9,111,-52],[-6,151,-83]],[100,87,70,38,3],24,29),
  sweep('bone',[[-1,55,-13],[10,79,1],[18,113,11],[18,130,8]],[84,70,33,3],19,17),
])
fork.kitFamily = 'spur'

const feelers = node('feelers',null,'双触须','detail',[0,0,0],[-1,1].flatMap(s => [
  sweep('leather',[[s*84,12,99],[s*115,15,135],[s*141,21,172],[s*172,41,204],
    [s*204,53,235],[s*234,55,269],[s*261,45,300]],[110,88,64,49,32,21,3],12,10),
  oval('shell',[s*91,15,107],[22,15,23],[0,s*27,0]),
]))
function headKit(armored: boolean): TokenKit {
  const jaw = node('head',null,'楔首','head',[0,-11,212],[
    flesh([0,-10,21],armored ? [141,49,122] : [162,64,146],[-4,0,0],.18),
    ...(armored ? [shell([0,35,22],[249,91,164],headShield)] : []),
  ],67)
  for (const s of [-1,1]) {
    jaw.forms.push(
      sweep('leather',[[s*87,-22,90],[s*127,-23,147],[s*141,-11,201],[s*123,6,242],[s*83,18,274]],[100,105,85,60,4],31,22),
      sweep('bone',[[s*139,-13,197],[s*125,5,239],[s*105,13,261],[s*83,18,274]],[89,68,38,3],23,16),
      sweep('leather',[[s*54,-37,97],[s*70,-46,142],[s*77,-40,164],[s*70,-34,180]],[91,83,43,4],15,12),
    )
    const [x,y,z] = armored ? onPlate(headShield[4],s*5/6,[0,35,22],[249,91,164]) : [s*120,25,81]
    jaw.forms.push(oval('ink',[x,y-2,z],[18,8,22],[0,s*25,-s*24]))
    for (let i=0;i<3;i++) jaw.forms.push(oval('eye',[x+s*(3-i*2),y+3,z-7+i*7],[4,3,5],[0,s*20,0]))
  }
  return {name:'楔首与触须',parts:[jaw,{...feelers,parent:'head'}]}
}

const saddle = node('saddle',null,'行旅驮具','gear',[0,0,0],[
  ...[tergite[2],tergite[4]].map(row => {
    const path = Array.from({length:17},(_,i) => onPlate(row,(i-8)/8,[0,48,0],[274,129,146]))
    return sweep('leather',path,path.map(() => 100),10,8)
  }),
  drum('cloth',[0,221,-30],[52,142,50],[0,0,90]),
  ...[-1,1].flatMap(s => [
    drum('leather',[s*95,221,-30],[55,12,54],[0,0,90]),
    relief('leather',[s*249,50,-16],[85,66,33],[[-92,67],[-73,96],[68,88],[97,49],[89,-66],[43,-91],[-74,-76]],[-6,s*73,-s*7]),
    relief('cloth',[s*269,70,-9],[75,37,16],[[-95,79],[84,73],[96,8],[33,-77],[-23,-89],[-88,-23]],[-5,s*73,-s*7]),
    oval('gold',[s*282,59,2],[7,8,6]),
  ]),
])
saddle.kitFamily = 'saddle'
const ground = node('shale',null,'页岩碎片','scenery',[0,0,0],[])
for (const [x,z,size,turn] of [[-403,247,96,-22],[-462,182,64,9],[-412,129,54,61],[331,-404,83,19],[406,-376,48,38]]) {
  ground.forms.push(relief('stone',[x,9,z],[size,Math.round(size*.59),14],
    [[-99,19],[-60,82],[23,95],[93,43],[79,-28],[34,-86],[-39,-75],[-82,-43]],[-86,0,turn]))
}

export const crawlerKits = [segmentKit(),headKit(true),kit({...tail}),kit({...leg(1,274,0),parent:null}),kit(plate(274)),kit(spur),kit(fork),kit(feelers),kit(saddle),kit(ground),...cavernKits]

export function attachCrawlerPart(design: TokenDesign, item: TokenKit, parent: TokenPart, at?: TokenVector): string {
  if (item.parts[0].role === 'segment') {
    let anchor = parent
    while (anchor.parent && !['body','segment'].includes(anchor.role)) anchor = design.parts.find(p => p.id === anchor.parent)!
    return insertTokenSegment(design, anchor.id, item)
  }
  const id = attachTokenKit(design,item,parent.id,at)
  if (item.parts[0].kitFamily === 'spur') {
    const part = design.parts.find(p => p.id === id)!
    if (!at) part.at = parent.role === 'head' ? [0,85,83] : parent.role === 'tail' ? [0,70,-97] : [0,189,0]
    part.rotation = [parent.role === 'head' ? 59 : parent.role === 'tail' ? -71 : -16,0,0]
  }
  if (item.parts[0].kitFamily === 'saddle' && !at && (parent.role === 'body' || parent.role === 'segment')) {
    const fitted = design.parts.find(p => p.id === id)!
    const cover = design.parts.find(p => p.parent === parent.id && p.forms.some(f => f.shape === 'shell') && p.role === 'gear')
    const surface = cover?.forms.find(f => f.shape === 'shell')
    if (cover && surface) {
      fitted.at = [...cover.at]
      fitted.rotation = [...cover.rotation]
      fitted.scale = [surface.radii[0]/274*cover.scale[0],surface.radii[1]/129*cover.scale[1],surface.radii[2]/146*cover.scale[2]]
        .map(n => Math.max(.15,Math.min(5,n))) as TokenVector
    } else {
      const body = parent.forms.find(f => f.shape === 'flesh')
      if (body) {
        fitted.at = [...body.at]
        fitted.scale = [body.radii[0]/240,body.radii[1]/197,body.radii[2]/149]
          .map((n,i) => Math.max(.15,Math.min(5,n*parent.scale[i]))) as TokenVector
      }
    }
  }
  return id
}

export function repeatCrawlerSegment(design: TokenDesign, selection: TokenPart): string {
  let joint = selection
  while (joint.parent && joint.role !== 'segment') joint = design.parts.find(p => p.id === joint.parent)!
  const source = joint.role === 'segment' ? joint : design.parts.find(p => p.parent === joint.id && p.role === 'segment')
  const repeat = source ? collectTokenSegment(design.parts,source.id) : design.style === 'block' ? blockSegmentKit : segmentKit()
  let n = design.parts.filter(p => p.role === 'segment').length + 1
  while (design.parts.some(p => p.name === '体节 ' + n)) n++
  const [root, ...children] = repeat.parts
  return insertTokenSegment(design, joint.id, { ...repeat, parts: [{ ...root, name: '体节 ' + n }, ...children] }, Boolean(source))
}

export function fitCrawlerSaddle(design: TokenDesign, selected?: TokenPart): string {
  let parent = selected
  while (parent?.parent && parent.role !== 'segment') parent = design.parts.find(p => p.id === parent!.parent)
  const segments = design.parts.filter(p => p.role === 'segment')
  if (parent?.role !== 'segment') parent = segments[Math.floor(segments.length / 2)] ?? design.parts[0]
  return design.parts.find(p => p.parent === parent.id && p.kitFamily === 'saddle')?.id ?? attachCrawlerPart(design,kit(saddle),parent)
}

export function createCrawler(armored: boolean): TokenDesign {
  const root = node('abdomen',null,'腹基','body',[0,183,-391],[flesh([0,-5,0],[181,81,133],undefined,.2)])
  const design: TokenDesign = { version:1, bodyPlan:'segmented',parts:[root],activePose:'crawl',base:'round',footprintMm:1690,
    palette:{skin:'#38352f',shell:'#46534d',cloth:'#71604d',leather:'#493b31',metal:'#505658',bone:'#a38b6a',
      wood:'#594735',stone:'#514e46',gold:'#ae8553',eye:'#92713f',ink:'#222825',warpaint:'#9d7152'},
    poses:[{id:'crawl',name:'潜行',turns:{},targets:{}},{id:'alert',name:'昂首警戒',turns:{},targets:{}}] }
  const tailId = attachTokenKit(design,kit(tail),root.id)
  const rear = attachTokenKit(design,segmentKit('后体节',235,armored,169,-32),root.id)
  const middle = attachTokenKit(design,segmentKit('中体节',274,armored,224,6),rear)
  const front = attachTokenKit(design,segmentKit('前体节',285,armored,224,41),middle)
  const head = attachTokenKit(design,headKit(armored),front)
  if (armored) {
    attachCrawlerPart(design,kit(spur),design.parts.find(p => p.id === head)!)
    attachTokenKit(design,kit(ground),root.id)
  }
  design.poses[0].turns = {[rear]:[0,-7,0],[middle]:[0,-9,0],[front]:[0,4,0],[head]:[0,15,0],[tailId]:[0,10,0]}
  design.poses[1].turns = {[rear]:[-3,-10,0],[middle]:[-14,-9,0],[front]:[-22,12,0],[head]:[7,12,0],[tailId]:[-5,16,0]}
  return tokenSchema.parse(design)
}
