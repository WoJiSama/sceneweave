import type { TokenForm, TokenKit, TokenPart, TokenVector } from '@sceneweave/core'
import { flesh, form, loft, node, oval, relief, sweep } from './sculpt.js'

const almond: [number, number][] = [[-100,-8],[-68,39],[-7,62],[58,49],[100,11],[65,-24],[8,-44],[-49,-38]]

export const elderMane = node('mane', null, '束环鬃辫', 'gear', [0,0,0], [
  loft('leather',[0,66,-27],[158,125,130],[[-91,93,97,-5,182],[-33,99,104,-3,168],[8,100,102,0,152],
    [45,94,98,0,131],[72,80,93,0,111],[91,60,77,-4,89],[104,34,51,-10,43],[109,13,24,-14,0]]),
  oval('leather',[0,204,-64],[56,50,52],[-18,0,-12]),
  loft('gold',[0,175,-61],[43,10,43],[[-94,97,97,0,0],[82,99,99,0,0]]),
  ...[-1,1].flatMap(s => [
    sweep('leather',[[s*103,149,52],[s*142,99,30],[s*151,54,23],[s*144,6,33],[s*132,-46,62],[s*102,-66,94]],
      [36,100,99,91,72,12],19,14),
    sweep('leather',[[s*135,46,-84],[s*149,4,-92],[s*159,-46,-88],[s*150,-100,-102],[s*142,-133,-118]],[81,100,82,47,7],21,16),
    sweep('leather',[[s*95,-47,100],[s*89,-70,121],[s*56,-91,141],[s*24,-105,148],[s*6,-133,137]],
      [15,85,100,95,62],22,15),
  ]),
  oval('gold',[1,-136,137],[21,11,18],[0,0,-8]),
  sweep('leather',[[1,-139,137],[-3,-152,140],[3,-172,133],[16,-190,125]],[74,99,61,8],18,14),
])

function eyeSide(single: boolean, side: number, elder: boolean) {
  const w = single ? 49 : 33, h = single ? 34 : elder ? 12 : 15
  const s = side || 1, dx = single ? -3 : (elder ? -4 : 2) - side * 3
  const opening: [number, number][] = almond.map(([x,y]) => [s*x,y])
  const forms: TokenForm[] = [
    relief('ink', [0,0,-2], [w + 4,h + 4,7], opening),
    relief('eye', [0,0,3], [w,h,6], opening),
    oval('gold', [dx,0,7], [single ? 19 : 12,single ? 19 : 9,4]),
    oval('ink', [dx,0,11], [single ? 9 : 6,single ? 14 : 7,3]),
    oval('eye', [dx - 3,3,15], [2,2,1]),
    sweep('skin', [[-s*w,-3,4],[-s*Math.round(w*0.55),-Math.round(h*0.45),7],[s*9,-Math.round(h*0.54),9],[s*w,0,0]], [18,83,92,10], 5),
    sweep('skin', [[-s*w,-1,3],[-s*Math.round(w*0.52),Math.round(h*0.44),9],[s*6,Math.round(h*0.60),11],
      [s*Math.round(w*0.67),Math.round(h*0.46),7],[s*w,0,1]], [13,86,100,72,8], single ? 7 : 5),
  ]
  return node('eye' + side, 'head', single ? '独眼' : side > 0 ? '左眼' : '右眼', 'detail',
    [side * (elder ? 67 : 72), single ? 61 : 58, single ? 139 : 125], forms)
}
export function headKit(single = false, elder = false): TokenKit {
  const neck = node('neck', null, '脖颈', 'neck', [0, 204, 0], [
    flesh([0,53,-2], [105,139,99]), flesh([0,42,-48], [87,108,81], [-12,0,0]),
  ], 99)
  const skull = flesh([0,61,-26], [elder ? 139 : 152,128,115], [-8,0,0], 0.36)
  const jaw = flesh([0,-50,27], [single ? 125 : 147,72,92], [4,0,0], 0.35)
  skull.control = '额头宽度'; jaw.control = '下颌宽度'
  const face: TokenForm[] = [skull, jaw, flesh([0,-76,99],[82,37,51], [0,0,0], 0.45),
    flesh([0,-12,91],[84,31,51], [0,0,0], 0.32)]
  for (const s of [1,-1]) {
    face.push(flesh([s * 94,9,69],[61,33,52], [0,s*17,s*16],0.40),
      flesh([s * 111,-42,42],[41,71,57],[-9,0,-s*16],0.37))
    if (!single) {
      face.push(flesh([s*67,89,89],[73,32,42],[0,s*10,s*(elder ? 10 : 16)],0.48),
        { ...flesh([s*73,56,154],[49,24,34],[0,s*10,s*10]), carve:true })
    }
  }
  if (single) face.push(flesh([0,93,91],[95,28,49],[-12,0,3],0.5), { ...flesh([0,59,145],[61,33,37]), carve:true })
  const head = node('head','neck','头部','head',[0,137,29],face,91)
  const parts = [neck,head,...(single ? [0] : [1,-1]).map(s=>eyeSide(single,s,elder))]
  const nose = node('nose','head','鼻梁','detail',[0,24,134],[
    relief('skin',[0,8,7],[29,single ? 39 : 58,25],[[-41,99],[46,86],[73,6],[98,-63],[18,-98],[-88,-62],[-65,-16]],[-20,0,1]),
    oval('skin',[0,-22,33],[32,21,25],[-13,0,0]),
    ...[-1,1].map(s=>oval('skin',[s*27,-23,25],[22,17,23],[0,s*12,0])),
    oval('ink',[-25,-32,44],[11,6,4],[-19,-14,15]),oval('ink',[25,-32,44],[11,6,4],[-19,14,-15]),
  ])
  parts.push(nose)
  const snarl = elder ? 5 : -4
  head.forms.push({ ...flesh([0,-38,149],[78,10,17],[0,0,-4]), carve:true },
    sweep('ink',[[-90,-49,126],[-64,-41,145],[-24,-34,155],[20,-34,156],[56,-41,147],[90,-49+snarl,127]],[7,71,100,91,68,6],5,6),
    sweep('skin',[[-93,-54,124],[-63,-49,144],[-20,-41,155],[19,-42,155],[56,-49,146],[93,-55+snarl,125]],[9,56,94,100,63,9],9,7),
    sweep('skin',[[-93,-46,124],[-65,-34,143],[-24,-28,153],[20,-28,154],[57,-33,145],[92,-46+snarl,125]],[12,58,74,71,56,8],6))
  for (const s of [1,-1]) {
    const sx = (x:number,y:number,z:number): TokenVector => [s*x+0,y,z]
    parts.push(node('ear'+s,'head',s>0?'左耳':'右耳','detail',sx(149,39,-2),[
      relief('skin',sx(28,12,1),[60,51,23],[[-86,-17],[-60,50],[6,68],[100,88],[74,5],[20,-67],[-29,-87]].map(([x,y])=>[s*x,y]),[0,s*24,0]),
      relief('leather',sx(31,15,18),[39,35,6],[[-93,20],[-10,49],[98,84],[42,-10],[-16,-82],[-67,-77]].map(([x,y])=>[s*x,y]),[0,s*23,0]),
      form('band','gold',sx(24,-20,15),[12,18,5],[0,s*22,0]),
    ]))
    const crooked = (elder && s < 0) || (single && s > 0)
    parts.push(node('tusk'+s,'head',s>0?'左獠牙':'右獠牙','detail',sx(78,-47,143),[
      sweep('bone',[sx(0,0,0),sx(7,10,12),sx(16,24,21),sx(crooked?17:23,crooked?33:44,21),sx(crooked?15:23,crooked?40:63,14)],
        [87,100,72,40,crooked?24:3],single ? 12 : 17,single ? 10 : 15),
    ]))
    if (!single) head.forms.push(relief('skin',sx(68,77,116),[65,22,20],
      [[-99,-9],[-74,66],[2,95],[93,61],[100,1],[22,-24],[-70,-71]].map(([x,y])=>[s*x,y]),[2,s*17,s*(elder?9:16)]),
      relief('skin',sx(100,22,109),[41,23,13],[[-99,-20],[-74,34],[46,98],[97,72],[74,-21],[-30,-76]].map(([x,y])=>[s*x,y]),[3,s*26,s*11]))
    if (!single) {
      // Lower eyelid folds and temple planes follow the cheekbone.
      head.forms.push(sweep('skin',[sx(43,34,133),sx(72,28,131),sx(107,30,113),sx(135,37,85)],[8,80,60,8],5,4),
        sweep('skin',[sx(45,3,159),sx(65,-8,156),sx(86,-22,147),sx(100,-35,135)],[8,75,90,8],6))
    }
  }
  if (elder) {
    head.forms.push(sweep('bone',[[-111,109,98],[-91,86,130],[-82,68,140]],[10,72,16],4))
    parts.push({...elderMane, parent:'head'})
  }
  return {name:single?'独眼头颈':'食人魔头颈', parts}
}
