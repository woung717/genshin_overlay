export interface BBox {x0:number;y0:number;x1:number;y1:number}
/** Camera motion within a padded query needs no further SQLite read. */
export class SpatialCache<T> {
  private key=''; private bounds:BBox|null=null; private rows:T[]=[];
  clear():void {this.key='';this.bounds=null;this.rows=[];}
  get(key:string, view:BBox, load:(bounds:BBox)=>T[]):T[] {
    const b=this.bounds;
    if(key!==this.key || !b || view.x0<b.x0 || view.y0<b.y0 || view.x1>b.x1 || view.y1>b.y1){
      const px=Math.max(32,(view.x1-view.x0)*.5),py=Math.max(32,(view.y1-view.y0)*.5);
      const bounds={x0:view.x0-px,y0:view.y0-py,x1:view.x1+px,y1:view.y1+py};
      const rows=load(bounds);this.key=key;this.bounds=bounds;this.rows=rows;
    }
    return this.rows;
  }
}
