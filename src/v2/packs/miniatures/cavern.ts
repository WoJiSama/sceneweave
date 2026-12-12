import { attachTokenKit, tokenSchema } from '@sceneweave/core'
import type { TokenDesign, TokenForm, TokenKit, TokenPart, TokenVector } from '@sceneweave/core'
import { flesh, loft, node, oval, relief, sweep } from './sculpt.js'

const kit = (part: TokenPart): TokenKit => ({ name: part.name, parts: [part] })

function claw(side: 1 | -1) {
  const p = (x: number, y: number, z: number): TokenVector => [side * x, y, z]
  const part = node(side > 0 ? 'crush-claw' : 'shear-claw', null, side > 0 ? '左裂钳（大）' : '右裂钳（小）',
    'detail', p(208, -5, 66), [
      sweep('leather', [p(0,0,0),p(77,-7,37),p(132,-33,81),p(148,-35,125)], [104,108,87,66], 63, 45),
      sweep('shell', [p(80,-6,31),p(135,-13,52),p(178,-27,102),p(201,-22,188),p(196,-16,240)], [56,118,108,93,62], 79, 57),
      sweep('shell', [p(198,-22,173),p(236,-5,257),p(240,2,324),p(210,12,381),p(155,16,425)], [88,89,68,40,3], 57, 43),
      sweep('bone', [p(225,0,319),p(206,12,370),p(182,14,400),p(155,16,426)], [57,56,36,3], 48, 36),
      sweep('shell', [p(157,-36,183),p(109,-38,246),p(100,-32,305),p(119,-23,358),p(145,-17,381)], [94,71,64,41,3], 52, 34),
      sweep('bone', [p(105,-30,303),p(116,-23,348),p(144,-17,382)], [70,48,3], 37, 27),
      ...[0, 1, 2].map(i => sweep('bone', [p(204,3,248+i*30),p(180,5,254+i*30),p(159,6,270+i*30)], [87,65,3], 15-i*2, 12-i*2)),
      sweep('leather', [p(144,20,99),p(179,35,138),p(211,25,204),p(230,13,269)], [89,100,81,3], 12, 9),
    ])
  if (side < 0) part.scale = [.72, .71, .75]
  return part
}

function shovelFoot(side: 1 | -1) {
  const p = (x: number, y: number, z: number): TokenVector => [side * x, y, z]
  return node(side > 0 ? 'shovel-left' : 'shovel-right', null, side > 0 ? '左掘土足' : '右掘土足', 'leg', p(222,-15,-42), [
    sweep('leather', [p(0,8,0),p(63,18,-13),p(109,6,-42),p(146,-49,-68),p(166,-111,-84)], [81,101,112,81,54], 39, 34),
    sweep('shell', [p(72,8,-25),p(119,10,-49),p(149,-33,-66),p(168,-98,-81),p(191,-124,-74)], [56,110,100,74,43], 46, 31),
    relief('shell',p(202,-126,-64),[62,78,24],[[-95,-45],[-62,-89],[39,-82],[97,-49],[78,10],[64,70],[13,96],[-63,64]],[-79,side*13,side*25]),
    ...[-1,0,1].map(i => sweep('bone', [p(189+i*26,-130,-25),p(210+i*29,-142,8),p(224+i*28,-145,48-Math.abs(i)*13)], [102,84,4], 18, 11)),
  ])
}

const shield = node('shovel-shield',null,'楔形护头甲','gear',[0,20,27],[
  { shape:'shell', paint:'shell', at:[0,20,0], radii:[266,99,191], sections:[
    [-99,93,-71,32,-45],[-72,114,-62,98,-43],[-28,108,-54,112,-31],
    [23,92,-32,102,-24],[68,60,-20,70,-13],[94,36,-34,38,-4],[106,20,-44,-10,0],
  ] },
  ...[-1,1].flatMap(s => [
    sweep('shell', [[s*175,63,-101],[s*238,35,-60],[s*237,13,35],[s*177,-8,100],[s*85,-17,181]], [44,94,85,72,3], 31, 21),
    sweep('bone', [[s*162,-13,91],[s*115,-29,151],[s*81,-34,187],[s*67,-36,230]], [74,86,57,3], 23, 16),
    sweep('leather', [[s*78,95,-117],[s*96,95,-55],[s*109,82,14],[s*84,76,61]], [3,91,67,3], 10, 6),
  ]),
])

function annuli(width: number, height: number, length: number): TokenForm[] {
  return [
    flesh([0,0,0],[Math.round(width*.72),Math.round(height*.74),Math.round(length*1.18)]),
    loft('shell', [0,0,0], [width,Math.round(length*.81),height], [
      [-100,68,69,-4,0],[-86,90,92,-3,0],[-69,101,102,-2,0],[-50,95,96,-1,0],
      [-37,88,89,1,0],[-25,99,98,2,0],[-8,106,106,2,0],[12,101,102,2,0],
      [26,90,90,1,0],[38,96,94,0,0],[56,101,100,-1,0],[73,93,91,-2,0],
      [88,79,79,-3,0],[100,68,69,-3,0],
    ], .023, [90,0,0]),
  ]
}

function softSegment(name = '软环体节', width = 157, height = 109, length = 110, stride = 173) {
  return node('annulus',null,name,'segment',[0,0,stride],annuli(width,height,length),Math.round(height*.64))
}

const hook = node('sting',null,'返刺尾钩','tail',[0,-4,-73],[
  sweep('skin',[[0,0,40],[0,-2,-42],[2,-2,-112],[28,8,-152],[49,41,-181]],[105,96,72,54,34],97,60),
  sweep('shell',[[6,30,-78],[15,31,-120],[29,36,-153],[49,60,-188],[68,88,-203]],[90,99,76,50,20],64,41),
  sweep('bone',[[44,43,-156],[67,65,-203],[98,98,-231],[128,129,-217],[145,137,-176],[131,142,-151]],[100,91,74,54,31,3],42,37),
  sweep('bone',[[30,37,-143],[13,50,-178],[-9,72,-184]],[88,69,3],25,21),
])

const whiskers = node('sand-whiskers',null,'沙纹感须','detail',[0,4,12],[-1,1].flatMap(s => [
  sweep('leather',[[s*123,15,-26],[s*166,20,7],[s*220,28,51],[s*271,35,101],[s*279,24,168],[s*245,12,205]],
    [110,101,75,53,29,3],19,15),
  sweep('bone',[[s*139,-28,-1],[s*177,-25,48],[s*205,-22,98],[s*220,-27,150]],[94,70,48,3],13,10),
]))

function mouthKit(): TokenKit {
  const throat = node('mouth',null,'三瓣口器','head',[0,18,157],[
    ...annuli(178,129,86),
    oval('leather',[0,0,64],[164,119,46]),
    oval('ink',[0,0,101],[121,94,19]),
    ...[-1,1].map(s => sweep('leather',[[s*87,44,107],[s*71,21,113],[s*42,-20,113],[s*13,-48,111]],
      [92,83,53,3],13,7)),
  ],67)
  const jaws = [0,120,240].map((angle, i) => {
    const radians = angle*Math.PI/180
    const jaw = node('lobe-'+i,'mouth',['上颚瓣','右颚瓣','左颚瓣'][i],'detail',
      [Math.round(-93*Math.sin(radians)),Math.round(93*Math.cos(radians)),64],[
        relief('shell',[0,44,48],[82,78,32],[[-96,-39],[-85,34],[-50,83],[0,98],[50,83],[85,34],[96,-39],[48,-92],[-48,-92]],[-44,0,0]),
        sweep('leather',[[-60,6,30],[-38,56,83],[0,81,106],[38,56,83],[60,6,30]],[66,102,112,102,66],21,22),
        ...[-1,1].map(s => sweep('skin',[[s*65,22,42],[s*54,55,61],[s*37,76,84],[s*23,85,96]],[90,74,54,3],12,8)),
        ...[-2,-1,0,1,2].map(t => sweep('bone',[[t*24,44-Math.abs(t)*6,72],[t*22,43-Math.abs(t)*6,99],[t*17,12-Math.abs(t)*2,123-Math.abs(t)*7]],[111,92,4],15,13)),
      ])
    jaw.rotation = [0,0,angle]
    return jaw
  })
  return { name: throat.name, parts: [throat,...jaws,{...whiskers,parent:throat.id}] }
}

const major = claw(1), minor = claw(-1), leftFoot = shovelFoot(1), rightFoot = shovelFoot(-1)
export const cavernKits = [kit(major),kit(minor),kit(leftFoot),kit(rightFoot),kit(shield),kit(softSegment()),mouthKit(),kit(whiskers),kit(hook)]

export function createBurrower(): TokenDesign {
  const root = node('burrower',null,'扁腹','body',[0,153,-301],[
    flesh([0,-19,0],[240,90,185],undefined,.17),
    { shape:'shell', paint:'shell', at:[0,19,-13], radii:[308,104,197], sections:[
      [-106,27,-36,10,-6],[-83,64,-49,58,-5],[-48,90,-55,95,-8],[-5,100,-41,115,-10],[54,92,-39,100,-11],[99,70,-38,59,-8],
    ] },
  ])
  const design: TokenDesign = { version:1,bodyPlan:'segmented',parts:[root],base:'round',footprintMm:1630,activePose:'dig',
    palette:{ skin:'#423026',shell:'#55463e',leather:'#4b3128',cloth:'#645047',metal:'#56555c',bone:'#b39671',
      wood:'#594735',stone:'#514842',gold:'#957448',eye:'#825449',ink:'#21151b',warpaint:'#ae6845' },
    poses:[{id:'dig',name:'伏地掘进',turns:{},targets:{}},{id:'cleave',name:'裂钳扬击',turns:{},targets:{}}] }
  const chest = node('burrow-chest',null,'裂钳胸甲','segment',[0,4,273],[
    flesh([0,-20,6],[251,82,184],undefined,.17),
    { shape:'shell', paint:'shell', at:[0,30,-7], radii:[318,103,191], sections:[
      [-112,88,-40,75,-47],[-76,101,-40,108,-40],[-21,105,-58,130,-37],[23,100,-62,124,-27],
      [68,83,-41,86,-10],[97,66,-27,43,-4],
    ] },
    ...[-1,1].map(s => sweep('leather',[[s*197,53,-143],[s*223,72,-90],[s*229,77,-36],[s*223,74,20],[s*202,65,74]], [4,95,100,77,3], 13,9)),
  ],91)
  const front = attachTokenKit(design,kit(chest),root.id)
  const head = node('burrow-head',null,'掘穴钝首','head',[0,-17,215],[
    flesh([0,-9,0],[156,54,142],undefined,.24),
    oval('ink',[0,-20,102],[119,50,46]),
    ...[-1,1].map(s => sweep('bone',[[s*82,-26,107],[s*83,-33,144],[s*48,-30,168]],[96,83,3],20,15)),
  ],61)
  const headId = attachTokenKit(design,kit(head),front)
  attachTokenKit(design,kit(shield),headId)
  const big = attachTokenKit(design,kit(major),front)
  const small = attachTokenKit(design,kit(minor),front)
  const steps = [leftFoot,rightFoot].flatMap((foot,i) => {
    const s = i === 0 ? 1 : -1
    const hind = attachTokenKit(design,kit(foot),root.id,[s*174,-3,-125])
    const mid = attachTokenKit(design,kit(foot),root.id,[s*226,7,6])
    const fore = attachTokenKit(design,kit(foot),front,[s*249,-2,-117])
    return [hind,mid,fore]
  })
  const crawl = Object.fromEntries(steps.map((id,i) => [id,[0,([37,8,-14][i%3])*(i<3 ? 1 : -1),0]])) as Record<string,TokenVector>
  design.poses[0].turns = {...crawl,[big]:[2,11,0],[small]:[0,-21,0],[headId]:[5,-3,0]}
  design.poses[1].turns = {...crawl,[front]:[-8,-5,2],[headId]:[-13,14,0],[big]:[-43,15,-50],[small]:[-4,-30,9]}
  return tokenSchema.parse(design)
}

export function createSandworm(): TokenDesign {
  const root = node('sandworm',null,'尾根','body',[0,118,-524],annuli(122,87,104))
  const design: TokenDesign = { version:1,bodyPlan:'segmented',parts:[root],base:'round',footprintMm:1860,activePose:'slither',
    palette:{ skin:'#7f5548',shell:'#91634e',leather:'#583841',cloth:'#785347',metal:'#5c514c',bone:'#bea284',
      wood:'#675039',stone:'#5e514a',gold:'#98654a',eye:'#6e464d',ink:'#201322',warpaint:'#c38b64' },
    poses:[{id:'slither',name:'贴沙潜游',turns:{},targets:{}},{id:'scent',name:'盘身探口',turns:{},targets:{}}] }
  const tail = attachTokenKit(design,kit(hook),root.id)
  const joints: string[] = []
  for (const [i,width] of [135,151,158,160,151].entries()) {
    const segment = softSegment('软环 '+(i+1),width,Math.round(width*.69),111,169)
    joints.push(attachTokenKit(design,kit(segment),joints.at(-1) ?? root.id))
  }
  const mouth = attachTokenKit(design,mouthKit(),joints.at(-1)!)
  const lobes = design.parts.filter(p => p.parent === mouth && p.name.endsWith('颚瓣'))
  design.poses[0].turns = {
    [tail]:[-2,18,0],[joints[0]]:[0,-26,0],[joints[1]]:[0,-20,0],[joints[2]]:[0,13,0],
    [joints[3]]:[0,29,0],[joints[4]]:[-6,23,0],[mouth]:[-47,10,0],
    [lobes[0].id]:[16,0,0],[lobes[1].id]:[13,0,0],[lobes[2].id]:[13,0,0],
  }
  design.poses[1].turns = {
    [tail]:[-7,31,0],[joints[0]]:[0,-39,0],[joints[1]]:[0,-34,0],[joints[2]]:[-11,14,0],
    [joints[3]]:[-29,32,4],[joints[4]]:[-25,28,0],[mouth]:[-21,8,-6],
    [lobes[0].id]:[-13,0,0],[lobes[1].id]:[-8,9,0],[lobes[2].id]:[-8,-9,0],
  }
  return tokenSchema.parse(design)
}
