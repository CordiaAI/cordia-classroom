# Bone labels for the skull (faces of the base mesh). The bundle marks most bones with sculpt face sets; set 7 holds the
# occipital plus everything left unmarked (the cranial cavity and the orbit walls), which is split here by the bone that
# lies there: orbit roof frontal, medial wall ethmoid behind the lacrimal, lateral wall and apex sphenoid, and each patch
# of the cavity by the bone it is the inside of. Lengths are metres from the skull object's origin, x to its left, z up.
import math, numpy as np, collections
from mathutils import Vector
from mathutils.bvhtree import BVHTree
SET={1:'frontal',2:'nasal-l',12:'nasal-r',3:'lacrimal-l',13:'lacrimal-r',4:'maxilla-l',14:'maxilla-r',5:'zygomatic-l',15:'zygomatic-r',
 6:'temporal-l',16:'temporal-r',8:'sphenoid',17:'sphenoid',9:'parietal-l',18:'parietal-r',10:'vomer',11:'ethmoid',33:'mandible',34:'teeth-upper',35:'teeth-lower',7:'occipital'}
def segment(me):
    fs=np.zeros(len(me.polygons),dtype=np.int32); me.attributes['.sculpt_face_set'].data.foreach_get('value',fs)
    lab=np.array([SET[v] for v in fs],dtype=object)
    C=[p.center.copy() for p in me.polygons]; N=[p.normal.copy() for p in me.polygons]
    bvh=BVHTree.FromPolygons([v.co.copy() for v in me.vertices],[tuple(p.vertices) for p in me.polygons])
    ef=collections.defaultdict(list)
    for p in me.polygons:
        for k in p.edge_keys: ef[k].append(p.index)
    nb=[[g for k in p.edge_keys for g in ef[k] if g!=p.index] for p in me.polygons]
    def sees(P,i):
        d=C[i]-P; L=d.length
        if d.dot(N[i])>=0: return False
        h=bvh.ray_cast(P,d/L,L+.001); return h[2]==i
    seven=np.where(fs==7)[0]
    orbit={}; cavity=set()
    inside=[Vector(p) for p in((0,.03,.05),(0,-.02,.06),(0,.08,.05),(.03,.03,.02),(-.03,.03,.02),(0,.05,.0),(.02,.0,.03),(-.02,.0,.03),(0,.02,.005))]
    for i in seven:
        for s in(1,-1):
            for P in((.033,-.045,.008),(.030,-.03,.008),(.033,-.03,.014),(.028,-.022,.008),(.036,-.03,.004),(.030,-.018,.010)):
                if C[i].y<.004 and sees(Vector((s*P[0],P[1],P[2])),i): orbit[i]=s
        if i not in orbit and any(sees(P,i) for P in inside): cavity.add(i)
    # walls of the slit between orbit and cavity: neither sees them; they go to the sphenoid (the superior orbital fissure and optic canal lie in it)
    rest=[i for i in seven if i not in cavity and i not in orbit]
    for i in rest:
        if C[i].y<.02 and C[i].z>-.012: lab[i]='sphenoid'
    for i,s in orbit.items():
        x=C[i].x*s; y=C[i].y
        nx=N[i].x*s
        if y>-.014: lab[i]='sphenoid'                         # the apex
        elif nx>.35 and x<.03: lab[i]='ethmoid'               # medial wall behind the lacrimal
        elif N[i].z<-.62 and C[i].z>.012: lab[i]='frontal'    # roof
        elif x<.0235: lab[i]='ethmoid'
        else: lab[i]='sphenoid'                               # lateral wall: greater wing
    # one clean border: majority of neighbours, orbit faces only
    for _ in range(4):
        new=lab.copy()
        for i in orbit:
            c=collections.Counter(lab[g] for g in nb[i] if g in orbit); t=c.most_common(1)
            if t and t[0][1]>=3: new[i]=t[0][0]
        lab=new
    # the inner table takes the bone it is the inside of
    inner={'nasal-l':'ethmoid','nasal-r':'ethmoid','maxilla-l':'ethmoid','maxilla-r':'ethmoid','vomer':'sphenoid','lacrimal-l':'ethmoid','lacrimal-r':'ethmoid','zygomatic-l':'sphenoid','zygomatic-r':'sphenoid'}
    lab2=lab.copy()
    for i in cavity:
        P=C[i]-N[i]*.0005; hit=bvh.ray_cast(P,-N[i],.05); j=hit[2]
        l=lab[j] if j is not None and j not in cavity else None
        lab2[i]=inner.get(l,l)
    while any(lab2[i] is None for i in cavity):
        new=lab2.copy()
        for i in cavity:
            if lab2[i] is None:
                c=collections.Counter(lab2[g] for g in nb[i] if lab2[g]).most_common(1)
                if c: new[i]=c[0][0]
        lab2=new
    for _ in range(6):
        new=lab2.copy()
        for i in cavity:
            c=collections.Counter(lab2[g] for g in nb[i] if g in cavity); t=c.most_common(1)
            if t and t[0][1]>=3: new[i]=t[0][0]
        lab2=new
    return lab2,cavity,orbit
