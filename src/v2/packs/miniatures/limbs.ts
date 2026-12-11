import type { TokenKit, TokenVector } from '@sceneweave/core'
import { flesh, node, oval, relief, sweep } from './sculpt.js'

export function limbKit(arm: boolean, s: number, stout = false): TokenKit {
  const text = s > 0 ? '左' : '右'
  const a = (x:number,y:number,z:number):TokenVector => [s*x+0,y,z]
  const root = node('upper',null,text+(arm?'上臂':'大腿'),arm?'upperArm':'thigh',
    arm ? a(stout?391:335,108,-4) : a(stout?198:161,-50,stout ? s*-27 : -6),
    arm ? [
      flesh(a(1,0,0),[121,116,113],[3,0,-s*18],0.19),flesh(a(27,-113,29),[81,143,91],[-9,0,s*15],0.22),
      flesh(a(37,-121,-49),[85,139,69],[12,0,s*17],0.16),
    ] : [
      flesh(a(18,-107,19),[118,173,115],[-8,0,s*10],0.22),flesh(a(43,-141,64),[76,138,79],[-12,0,s*14]),
      flesh(a(36,-130,-55),[83,155,81],[11,0,s*12]),
    ],arm?95:104)
  const lower = node('lower','upper',text+(arm?'前臂':'小腿'),arm?'forearm':'shin',
    arm ? a(stout?102:72,stout?-222:-244,-24) : a(stout?57:32,stout?-244:-335,stout?107:35),
    arm ? [flesh(a(12,-91,4),[98,134,91],[-8,0,s*8],0.23),flesh(a(23,-139,37),[65,115,54],[-11,0,s*9],0.28)] :
      [flesh(a(0,-95,-31),[88,153,91],[7,0,s*2]),flesh(a(0,-101,40),[71,139,60],[-8,0,s*3],0.35),
        flesh(a(1,5,55),[65,71,64],[10,0,0],0.43)],arm?72:71)
  const end = node('end','lower',text+(arm?'手':'脚'),arm?'hand':'foot',
    arm ? a(36,stout?-240:-250,66) : a(stout?19:9,stout?-307:-340,stout?-59:-30),
    arm ? [flesh(a(3,-42,10),[59,76,44],[-7,0,s*7],0.49)] : [
      flesh(a(0,-39,55),[97,57,141],[5,0,0],0.44),flesh(a(0,-42,-26),[79,58,69],[0,0,0],0.4),
    ],arm?49:61)
  if (arm) {
    for (let i=0;i<4;i++) {
      const y=-18-i*24, x=51-i*30
      const path = s>0 ? [a(34,y,23),a(42,y-2,48),a(29,y-5,72),a(7,y-7,82),a(-21+i*2,y-8,68)]
        : [a(x,-78,12),a(x+2,-100,30),a(x-3,-120+Math.abs(i-1)*8,41),a(x-12,-124+Math.abs(i-1)*8,54)]
      end.forms.push(sweep('skin',path,s>0?[96,100,95,83,62]:[100,91,77,52],16-i,15-i))
    }
    end.forms.push(sweep('skin',[a(-37,-5,9),a(-59,-19,24),a(-60,-41,53),a(-42,-56,69),a(-13,-59,70)],[100,97,84,72,50],22,19))
  } else {
    for (let i=0;i<4;i++) {
      const x=(i-1)*40-17
      end.forms.push(oval('skin',a(x,-68,170-Math.abs(i-1)*5),[29-i*2,24,48-i*5]),
        relief('bone',a(x,-56,202-i*5),[17-i,19-i,5],[[-92,57],[-32,87],[70,56],[84,-60],[14,-85],[-66,-67]],[-71,0,0]))
    }
  }
  return { name:text+(arm?'手臂':'腿'),parts:[root,lower,end] }
}
