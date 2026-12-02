import { polygonDistance } from '../../../shared/geometry/geometry.js'
import { reliefBounds } from '../../../shared/geometry/terrain-relief.js'
import type { PointMm } from '../../../shared/model/scene.js'
import type { ProjectedSurface, Projection } from '../../../shared/projection/types.js'
import { directionToLight } from '../../../shared/visual/directional-light.js'
import { blurWhiteMask } from './mask-blur.js'

/** Trace the sun's horizon on the visible height field. The grid axis follows the
 * sun, so sharp corners never generate extruded triangles or stitching gaps. */
export function drawCanyonCastShadows(ctx:CanvasRenderingContext2D, projection:Projection) {
  const env=projection.visual?.environment, light=env?.directionalLight
  if (!light?.intensity || !projection.terrain.some(a=>a.reliefFinish==='canyon-strata-v1')) return
  const [lx,ly,lz]=directionToLight(env), horizontal=Math.hypot(lx,ly)
  if(horizontal<.01) return
  const ux=-lx/horizontal,uy=-ly/horizontal, slope=lz/horizontal, bounds=projection.bounds
  const matrix=ctx.getTransform(), px=Math.max(Math.hypot(matrix.a,matrix.b),Math.hypot(matrix.c,matrix.d))
  const frame=[{x:bounds.x,y:bounds.y},{x:bounds.x+bounds.width,y:bounds.y},
    {x:bounds.x+bounds.width,y:bounds.y+bounds.height},{x:bounds.x,y:bounds.y+bounds.height}]
  const sunPoint=(p:PointMm)=>({x:p.x*ux+p.y*uy,y:-p.x*uy+p.y*ux})
  const visible=reliefBounds(frame.map(sunPoint)), terrain=projection.terrain
  const casters=terrain.map(a=>a.reliefFinish==='canyon-strata-v1' && !a.waterSurface && !projection.masks.some(mask=>polygonDistance(a.points,mask)<1e-6))
  if(!casters.some(Boolean)) return
  const tops=terrain.map((a,i)=>casters[i]?a.elevationMm+Math.max(0,...a.relief?.offsetsMm??[]):0)
  const foot=Math.min(0,...terrain.map(a=>a.elevationMm+Math.min(0,...a.relief?.offsetsMm??[])))
  const limits=reliefBounds(terrain.flatMap(area=>area.points.map(sunPoint)))
  // A cropped tile includes potential upstream casters, including a cliff just outside its view.
  const step=Math.max(18,1/px,Math.max(visible.width,visible.height)/1130,
    Math.min(limits.width,visible.width+(Math.max(...tops)-foot)/slope)/1700)
  const softnessMm=24+light.softness*520, padding=Math.ceil(softnessMm*3/step)*step
  const left=Math.floor(Math.max(limits.x,visible.x-(Math.max(...tops)-foot)/slope-padding)/step)*step
  const top=Math.floor((visible.y-padding)/step)*step, width=Math.ceil((visible.x+visible.width+padding-left)/step)
  const height=Math.ceil((visible.y+visible.height+padding-top)/step)
  if (width<1 || height<1) return
  const stamp=document.createElement('canvas'); stamp.width=width;stamp.height=height
  const pen=stamp.getContext('2d')!, boxes=terrain.map(a=>reliefBounds(a.points))
  const owners=new Uint16Array(width*height)
  // Scan-convert the actual visible polygon at cell centres. Interpolating colour-coded
  // owner IDs would turn a partially-covered edge into a different, taller caster.
  const draw=(area:ProjectedSurface,index:number)=>{
    for(const region of area.regionsMm??[{outerMm:area.points,holesMm:[]}]) {
      const lines=[region.outerMm,...region.holesMm].flatMap(ring=>{
        const contour=ring.map(sunPoint)
        return contour.flatMap((a,i)=>{
          const b=contour[(i+1)%contour.length]
          return a.y===b.y?[]:[{a,lo:Math.min(a.y,b.y),hi:Math.max(a.y,b.y),dx:(b.x-a.x)/(b.y-a.y)}]
        })
      })
      if(!lines.length) continue
      const first=Math.max(0,Math.ceil((Math.min(...lines.map(e=>e.lo))-top)/step-.5))
      const last=Math.min(height,Math.ceil((Math.max(...lines.map(e=>e.hi))-top)/step-.5))
      for(let y=first;y<last;y++) {
        const v=top+(y+.5)*step
        const cuts=lines.filter(e=>e.lo<=v&&v<e.hi).map(e=>e.a.x+(v-e.a.y)*e.dx).sort((a,b)=>a-b)
        for(let k=1;k<cuts.length;k+=2) {
          const start=Math.max(0,Math.min(width,Math.ceil((cuts[k-1]-left)/step-.5)))
          const end=Math.max(0,Math.min(width,Math.ceil((cuts[k]-left)/step-.5)))
          owners.fill(index,y*width+start,y*width+end)
        }
      }
    }
  }
  terrain.forEach((area,i)=>draw(area,i+1)); for(const room of projection.rooms) draw(room,0)
  const image=pen.createImageData(width,height), data=image.data, decay=step*slope
  const soft=60+light.softness*540, strength=Math.min(.55,light.intensity*.57)
  for(let y=0;y<height;y++) {
    const v=top+(y+.5)*step
    let horizon=-Infinity
    for(let x=0;x<width;x++) {
      const pixel=y*width+x, i=pixel*4, id=owners[pixel]-1
      horizon-=decay
      if(id<0) continue
      const area=terrain[id], g=area.relief, b=boxes[id]
      let z=area.elevationMm
      if (g) {
        const u=left+(x+.5)*step, wx=u*ux-v*uy, wy=u*uy+v*ux
        const a=Math.max(0,Math.min(g.columns-1,(wx-b.x)*(g.columns-1)/b.width)),d=Math.max(0,Math.min(g.rows-1,(wy-b.y)*(g.rows-1)/b.height))
        const col=Math.min(g.columns-2,Math.floor(a)), row=Math.min(g.rows-2,Math.floor(d)),t=a-col,s=d-row,index=row*g.columns+col
        const h=g.offsetsMm,A=h[index],B=h[index+1],C=h[index+g.columns+1],D=h[index+g.columns]
        z+=A+(t>=s?t*(B-A)+s*(C-B):t*(C-D)+s*(D-A))
      }
      const deficit=horizon-z
      if(deficit>18 && !area.bridgeSupport) {
        const f=Math.min(1,(deficit-18)/soft)
        data[i+3]=255*strength*f*f*(3-2*f)
      }
      if(casters[id] && z>horizon) horizon=z
    }
  }
  // Soften both the tip and the long, sun-aligned side of the shadow. The
  // receiving surface still owns its alpha after the penumbra has spread.
  blurWhiteMask(image,softnessMm/step)
  for(let k=0;k<owners.length;k++) {
    const i=k*4, area=terrain[owners[k]-1]
    data[i]=51;data[i+1]=47;data[i+2]=67
    if(!area || area.bridgeSupport) data[i+3]=0
    else if(area.waterSurface) data[i+3]*=.54
  }
  pen.putImageData(image,0,0)
  ctx.save();ctx.globalCompositeOperation='multiply';ctx.imageSmoothingEnabled=true
  ctx.transform(ux,uy,-uy,ux,0,0);ctx.drawImage(stamp,left,top,width*step,height*step);ctx.restore()
  stamp.width=stamp.height=0
}
