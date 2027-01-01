/*!
 * ModelPlan launch flight 0.1.0
 * Copyright (c) 2026 ModelPlan. Reserved: ModelPlan Official Visuals License 1.0.
 * SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
 * Contains three.js (MIT); its notice stands at the end of this file.
 */
var Mu=0,wc=1,Su=2;var qr=1,wu=2,Ns=3,bi=0,je=1,qe=2,fn=0,Hn=1,bn=2,Ec=3,Tc=4,Oi=5;var zi=100,Eu=101,Tu=102,Au=103,Ru=104,Fs=200,Vn=201,Cu=202,Iu=203,Yr=204,$r=205,Pu=206,Lu=207,Du=208,Uu=209,Nu=210,Fu=211,Bu=212,Ou=213,zu=214,qo=0,Yo=1,$o=2,gs=3,Zo=4,Jo=5,Ko=6,jo=7,Aa=0,ku=1,Hu=2,Mn=0,Ac=1,Rc=2,Cc=3,Ic=4,Pc=5,Lc=6,Dc=7;var Uc=300,Mi=301,ki=302,Bs=303,Ra=304,Zr=306,pi=1e3,In=1001,Qo=1002,De=1003,Vu=1004;var Jr=1005;var Ne=1006,Ca=1007;var Gn=1008;var en=1009,Nc=1010,Fc=1011,Os=1012,Ia=1013,Sn=1014,wn=1015,Be=1016,Pa=1017,La=1018,zs=1020,Bc=35902,Oc=35899,zc=1021,kc=1022,pn=1023,Dn=1026,Si=1027,Hc=1028,Da=1029,wi=1030,Ua=1031;var Na=1033,Kr=33776,jr=33777,Qr=33778,to=33779,Fa=35840,Ba=35841,Oa=35842,za=35843,ka=36196,Ha=37492,Va=37496,Ga=37488,Wa=37489,eo=37490,Xa=37491,qa=37808,Ya=37809,$a=37810,Za=37811,Ja=37812,Ka=37813,ja=37814,Qa=37815,tl=37816,el=37817,nl=37818,il=37819,sl=37820,rl=37821,ol=36492,al=36494,ll=36495,cl=36283,ul=36284,no=36285,hl=36286;var hr=2300,ta=2301,Go=2302,dc=2303,fc=2400,pc=2401,mc=2402;var Gu=3200;var io=0,Wu=1,En="",we="srgb",dr="srgb-linear",fr="linear",he="srgb";var Wo=7680;var Xu=519,qu=512,Yu=513,$u=514,dl=515,Zu=516,Ju=517,fl=518,Ku=519,Vc=35044;var Gc="300 es",vn=2e3,xs=2001;function Xd(i){for(let t=i.length-1;t>=0;--t)if(i[t]>=65535)return!0;return!1}function qd(i){return ArrayBuffer.isView(i)&&!(i instanceof DataView)}function ys(i){return document.createElementNS("http://www.w3.org/1999/xhtml",i)}function ju(){let i=ys("canvas");return i.style.display="block",i}var V0={},_s=null;function pr(...i){let t="THREE."+i.shift();_s?_s("log",t,...i):console.log(t,...i)}function Qu(i){let t=i[0];if(typeof t=="string"&&t.startsWith("TSL:")){let e=i[1];e&&e.isStackTrace?i[0]+=" "+e.getLocation():i[1]='Stack trace not available. Enable "THREE.Node.captureStackTrace" to capture stack traces.'}return i}function Yt(...i){i=Qu(i);let t="THREE."+i.shift();if(_s)_s("warn",t,...i);else{let e=i[0];e&&e.isStackTrace?console.warn(e.getError(t)):console.warn(t,...i)}}function $t(...i){i=Qu(i);let t="THREE."+i.shift();if(_s)_s("error",t,...i);else{let e=i[0];e&&e.isStackTrace?console.error(e.getError(t)):console.error(t,...i)}}function Ui(...i){let t=i.join(" ");t in V0||(V0[t]=!0,Yt(...i))}function th(i,t,e){return new Promise(function(n,s){function r(){switch(i.clientWaitSync(t,i.SYNC_FLUSH_COMMANDS_BIT,0)){case i.WAIT_FAILED:s();break;case i.TIMEOUT_EXPIRED:setTimeout(r,e);break;default:n()}}setTimeout(r,e)})}var eh={[qo]:Yo,[$o]:Ko,[Zo]:jo,[gs]:Jo,[Yo]:qo,[Ko]:$o,[jo]:Zo,[Jo]:gs},Un=class{addEventListener(t,e){this._listeners===void 0&&(this._listeners={});let n=this._listeners;n[t]===void 0&&(n[t]=[]),n[t].indexOf(e)===-1&&n[t].push(e)}hasEventListener(t,e){let n=this._listeners;return n===void 0?!1:n[t]!==void 0&&n[t].indexOf(e)!==-1}removeEventListener(t,e){let n=this._listeners;if(n===void 0)return;let s=n[t];if(s!==void 0){let r=s.indexOf(e);r!==-1&&s.splice(r,1)}}dispatchEvent(t){let e=this._listeners;if(e===void 0)return;let n=e[t.type];if(n!==void 0){t.target=this;let s=n.slice(0);for(let r=0,o=s.length;r<o;r++)s[r].call(this,t);t.target=null}}},Ve=["00","01","02","03","04","05","06","07","08","09","0a","0b","0c","0d","0e","0f","10","11","12","13","14","15","16","17","18","19","1a","1b","1c","1d","1e","1f","20","21","22","23","24","25","26","27","28","29","2a","2b","2c","2d","2e","2f","30","31","32","33","34","35","36","37","38","39","3a","3b","3c","3d","3e","3f","40","41","42","43","44","45","46","47","48","49","4a","4b","4c","4d","4e","4f","50","51","52","53","54","55","56","57","58","59","5a","5b","5c","5d","5e","5f","60","61","62","63","64","65","66","67","68","69","6a","6b","6c","6d","6e","6f","70","71","72","73","74","75","76","77","78","79","7a","7b","7c","7d","7e","7f","80","81","82","83","84","85","86","87","88","89","8a","8b","8c","8d","8e","8f","90","91","92","93","94","95","96","97","98","99","9a","9b","9c","9d","9e","9f","a0","a1","a2","a3","a4","a5","a6","a7","a8","a9","aa","ab","ac","ad","ae","af","b0","b1","b2","b3","b4","b5","b6","b7","b8","b9","ba","bb","bc","bd","be","bf","c0","c1","c2","c3","c4","c5","c6","c7","c8","c9","ca","cb","cc","cd","ce","cf","d0","d1","d2","d3","d4","d5","d6","d7","d8","d9","da","db","dc","dd","de","df","e0","e1","e2","e3","e4","e5","e6","e7","e8","e9","ea","eb","ec","ed","ee","ef","f0","f1","f2","f3","f4","f5","f6","f7","f8","f9","fa","fb","fc","fd","fe","ff"],G0=1234567,ps=Math.PI/180,vs=180/Math.PI;function Ln(){let i=Math.random()*4294967295|0,t=Math.random()*4294967295|0,e=Math.random()*4294967295|0,n=Math.random()*4294967295|0;return(Ve[i&255]+Ve[i>>8&255]+Ve[i>>16&255]+Ve[i>>24&255]+"-"+Ve[t&255]+Ve[t>>8&255]+"-"+Ve[t>>16&15|64]+Ve[t>>24&255]+"-"+Ve[e&63|128]+Ve[e>>8&255]+"-"+Ve[e>>16&255]+Ve[e>>24&255]+Ve[n&255]+Ve[n>>8&255]+Ve[n>>16&255]+Ve[n>>24&255]).toLowerCase()}function Jt(i,t,e){return Math.max(t,Math.min(e,i))}function Wc(i,t){return(i%t+t)%t}function Yd(i,t,e,n,s){return n+(i-t)*(s-n)/(e-t)}function $d(i,t,e){return i!==t?(e-i)/(t-i):0}function lr(i,t,e){return(1-e)*i+e*t}function Zd(i,t,e,n){return lr(i,t,1-Math.exp(-e*n))}function Jd(i,t=1){return t-Math.abs(Wc(i,t*2)-t)}function Kd(i,t,e){return i<=t?0:i>=e?1:(i=(i-t)/(e-t),i*i*(3-2*i))}function jd(i,t,e){return i<=t?0:i>=e?1:(i=(i-t)/(e-t),i*i*i*(i*(i*6-15)+10))}function Qd(i,t){return i+Math.floor(Math.random()*(t-i+1))}function tf(i,t){return i+Math.random()*(t-i)}function ef(i){return i*(.5-Math.random())}function nf(i){i!==void 0&&(G0=i);let t=G0+=1831565813;return t=Math.imul(t^t>>>15,t|1),t^=t+Math.imul(t^t>>>7,t|61),((t^t>>>14)>>>0)/4294967296}function sf(i){return i*ps}function rf(i){return i*vs}function of(i){return i>0&&Number.isInteger(i)&&2**Math.round(Math.log2(i))===i}function af(i){return Math.pow(2,Math.ceil(Math.log(i)/Math.LN2))}function lf(i){return Math.pow(2,Math.floor(Math.log(i)/Math.LN2))}function cf(i,t,e,n,s){let r=Math.cos,o=Math.sin,a=r(e/2),l=o(e/2),c=r((t+n)/2),d=o((t+n)/2),h=r((t-n)/2),u=o((t-n)/2),f=r((n-t)/2),m=o((n-t)/2);switch(s){case"XYX":i.set(a*d,l*h,l*u,a*c);break;case"YZY":i.set(l*u,a*d,l*h,a*c);break;case"ZXZ":i.set(l*h,l*u,a*d,a*c);break;case"XZX":i.set(a*d,l*m,l*f,a*c);break;case"YXY":i.set(l*f,a*d,l*m,a*c);break;case"ZYZ":i.set(l*m,l*f,a*d,a*c);break;default:Yt("MathUtils: .setQuaternionFromProperEuler() encountered an unknown order: "+s)}}function _n(i,t){switch(t.constructor){case Float32Array:return i;case Uint32Array:return i/4294967295;case Uint16Array:return i/65535;case Uint8Array:case Uint8ClampedArray:return i/255;case Int32Array:return Math.max(i/2147483647,-1);case Int16Array:return Math.max(i/32767,-1);case Int8Array:return Math.max(i/127,-1);default:throw new Error("THREE.MathUtils: Invalid component type.")}}function de(i,t){switch(t.constructor){case Float32Array:return i;case Uint32Array:return Math.round(i*4294967295);case Uint16Array:return Math.round(i*65535);case Uint8Array:case Uint8ClampedArray:return Math.round(i*255);case Int32Array:return Math.round(i*2147483647);case Int16Array:return Math.round(i*32767);case Int8Array:return Math.round(i*127);default:throw new Error("THREE.MathUtils: Invalid component type.")}}var so={DEG2RAD:ps,RAD2DEG:vs,generateUUID:Ln,clamp:Jt,euclideanModulo:Wc,mapLinear:Yd,inverseLerp:$d,lerp:lr,damp:Zd,pingpong:Jd,smoothstep:Kd,smootherstep:jd,randInt:Qd,randFloat:tf,randFloatSpread:ef,seededRandom:nf,degToRad:sf,radToDeg:rf,isPowerOfTwo:of,ceilPowerOfTwo:af,floorPowerOfTwo:lf,setQuaternionFromProperEuler:cf,normalize:de,denormalize:_n},at=class i{static{i.prototype.isVector2=!0}constructor(t=0,e=0){this.x=t,this.y=e}get width(){return this.x}set width(t){this.x=t}get height(){return this.y}set height(t){this.y=t}set(t,e){return this.x=t,this.y=e,this}setScalar(t){return this.x=t,this.y=t,this}setX(t){return this.x=t,this}setY(t){return this.y=t,this}setComponent(t,e){switch(t){case 0:this.x=e;break;case 1:this.y=e;break;default:throw new Error("THREE.Vector2: index is out of range: "+t)}return this}getComponent(t){switch(t){case 0:return this.x;case 1:return this.y;default:throw new Error("THREE.Vector2: index is out of range: "+t)}}clone(){return new this.constructor(this.x,this.y)}copy(t){return this.x=t.x,this.y=t.y,this}add(t){return this.x+=t.x,this.y+=t.y,this}addScalar(t){return this.x+=t,this.y+=t,this}addVectors(t,e){return this.x=t.x+e.x,this.y=t.y+e.y,this}addScaledVector(t,e){return this.x+=t.x*e,this.y+=t.y*e,this}sub(t){return this.x-=t.x,this.y-=t.y,this}subScalar(t){return this.x-=t,this.y-=t,this}subVectors(t,e){return this.x=t.x-e.x,this.y=t.y-e.y,this}multiply(t){return this.x*=t.x,this.y*=t.y,this}multiplyScalar(t){return this.x*=t,this.y*=t,this}divide(t){return this.x/=t.x,this.y/=t.y,this}divideScalar(t){return this.multiplyScalar(1/t)}applyMatrix3(t){let e=this.x,n=this.y,s=t.elements;return this.x=s[0]*e+s[3]*n+s[6],this.y=s[1]*e+s[4]*n+s[7],this}min(t){return this.x=Math.min(this.x,t.x),this.y=Math.min(this.y,t.y),this}max(t){return this.x=Math.max(this.x,t.x),this.y=Math.max(this.y,t.y),this}clamp(t,e){return this.x=Jt(this.x,t.x,e.x),this.y=Jt(this.y,t.y,e.y),this}clampScalar(t,e){return this.x=Jt(this.x,t,e),this.y=Jt(this.y,t,e),this}clampLength(t,e){let n=this.length();return this.divideScalar(n||1).multiplyScalar(Jt(n,t,e))}floor(){return this.x=Math.floor(this.x),this.y=Math.floor(this.y),this}ceil(){return this.x=Math.ceil(this.x),this.y=Math.ceil(this.y),this}round(){return this.x=Math.round(this.x),this.y=Math.round(this.y),this}roundToZero(){return this.x=Math.trunc(this.x),this.y=Math.trunc(this.y),this}negate(){return this.x=-this.x,this.y=-this.y,this}dot(t){return this.x*t.x+this.y*t.y}cross(t){return this.x*t.y-this.y*t.x}lengthSq(){return this.x*this.x+this.y*this.y}length(){return Math.sqrt(this.x*this.x+this.y*this.y)}manhattanLength(){return Math.abs(this.x)+Math.abs(this.y)}normalize(){return this.divideScalar(this.length()||1)}angle(){return Math.atan2(-this.y,-this.x)+Math.PI}angleTo(t){let e=Math.sqrt(this.lengthSq()*t.lengthSq());if(e===0)return Math.PI/2;let n=this.dot(t)/e;return Math.acos(Jt(n,-1,1))}distanceTo(t){return Math.sqrt(this.distanceToSquared(t))}distanceToSquared(t){let e=this.x-t.x,n=this.y-t.y;return e*e+n*n}manhattanDistanceTo(t){return Math.abs(this.x-t.x)+Math.abs(this.y-t.y)}setLength(t){return this.normalize().multiplyScalar(t)}lerp(t,e){return this.x+=(t.x-this.x)*e,this.y+=(t.y-this.y)*e,this}lerpVectors(t,e,n){return this.x=t.x+(e.x-t.x)*n,this.y=t.y+(e.y-t.y)*n,this}equals(t){return t.x===this.x&&t.y===this.y}fromArray(t,e=0){return this.x=t[e],this.y=t[e+1],this}toArray(t=[],e=0){return t[e]=this.x,t[e+1]=this.y,t}fromBufferAttribute(t,e){return this.x=t.getX(e),this.y=t.getY(e),this}rotateAround(t,e){let n=Math.cos(e),s=Math.sin(e),r=this.x-t.x,o=this.y-t.y;return this.x=r*n-o*s+t.x,this.y=r*s+o*n+t.y,this}random(){return this.x=Math.random(),this.y=Math.random(),this}*[Symbol.iterator](){yield this.x,yield this.y}},Nn=class{constructor(t=0,e=0,n=0,s=1){this.isQuaternion=!0,this._x=t,this._y=e,this._z=n,this._w=s}static slerpFlat(t,e,n,s,r,o,a){let l=n[s+0],c=n[s+1],d=n[s+2],h=n[s+3],u=r[o+0],f=r[o+1],m=r[o+2],y=r[o+3];if(h!==y||l!==u||c!==f||d!==m){let g=l*u+c*f+d*m+h*y;g<0&&(u=-u,f=-f,m=-m,y=-y,g=-g);let p=1-a;if(g<.9995){let M=Math.acos(g),E=Math.sin(M);p=Math.sin(p*M)/E,a=Math.sin(a*M)/E,l=l*p+u*a,c=c*p+f*a,d=d*p+m*a,h=h*p+y*a}else{l=l*p+u*a,c=c*p+f*a,d=d*p+m*a,h=h*p+y*a;let M=1/Math.sqrt(l*l+c*c+d*d+h*h);l*=M,c*=M,d*=M,h*=M}}t[e]=l,t[e+1]=c,t[e+2]=d,t[e+3]=h}static multiplyQuaternionsFlat(t,e,n,s,r,o){let a=n[s],l=n[s+1],c=n[s+2],d=n[s+3],h=r[o],u=r[o+1],f=r[o+2],m=r[o+3];return t[e]=a*m+d*h+l*f-c*u,t[e+1]=l*m+d*u+c*h-a*f,t[e+2]=c*m+d*f+a*u-l*h,t[e+3]=d*m-a*h-l*u-c*f,t}get x(){return this._x}set x(t){this._x=t,this._onChangeCallback()}get y(){return this._y}set y(t){this._y=t,this._onChangeCallback()}get z(){return this._z}set z(t){this._z=t,this._onChangeCallback()}get w(){return this._w}set w(t){this._w=t,this._onChangeCallback()}set(t,e,n,s){return this._x=t,this._y=e,this._z=n,this._w=s,this._onChangeCallback(),this}clone(){return new this.constructor(this._x,this._y,this._z,this._w)}copy(t){return this._x=t.x,this._y=t.y,this._z=t.z,this._w=t.w,this._onChangeCallback(),this}setFromEuler(t,e=!0){let n=t._x,s=t._y,r=t._z,o=t._order,a=Math.cos,l=Math.sin,c=a(n/2),d=a(s/2),h=a(r/2),u=l(n/2),f=l(s/2),m=l(r/2);switch(o){case"XYZ":this._x=u*d*h+c*f*m,this._y=c*f*h-u*d*m,this._z=c*d*m+u*f*h,this._w=c*d*h-u*f*m;break;case"YXZ":this._x=u*d*h+c*f*m,this._y=c*f*h-u*d*m,this._z=c*d*m-u*f*h,this._w=c*d*h+u*f*m;break;case"ZXY":this._x=u*d*h-c*f*m,this._y=c*f*h+u*d*m,this._z=c*d*m+u*f*h,this._w=c*d*h-u*f*m;break;case"ZYX":this._x=u*d*h-c*f*m,this._y=c*f*h+u*d*m,this._z=c*d*m-u*f*h,this._w=c*d*h+u*f*m;break;case"YZX":this._x=u*d*h+c*f*m,this._y=c*f*h+u*d*m,this._z=c*d*m-u*f*h,this._w=c*d*h-u*f*m;break;case"XZY":this._x=u*d*h-c*f*m,this._y=c*f*h-u*d*m,this._z=c*d*m+u*f*h,this._w=c*d*h+u*f*m;break;default:Yt("Quaternion: .setFromEuler() encountered an unknown order: "+o)}return e===!0&&this._onChangeCallback(),this}setFromAxisAngle(t,e){let n=e/2,s=Math.sin(n);return this._x=t.x*s,this._y=t.y*s,this._z=t.z*s,this._w=Math.cos(n),this._onChangeCallback(),this}setFromRotationMatrix(t){let e=t.elements,n=e[0],s=e[4],r=e[8],o=e[1],a=e[5],l=e[9],c=e[2],d=e[6],h=e[10],u=n+a+h;if(u>0){let f=.5/Math.sqrt(u+1);this._w=.25/f,this._x=(d-l)*f,this._y=(r-c)*f,this._z=(o-s)*f}else if(n>a&&n>h){let f=2*Math.sqrt(1+n-a-h);this._w=(d-l)/f,this._x=.25*f,this._y=(s+o)/f,this._z=(r+c)/f}else if(a>h){let f=2*Math.sqrt(1+a-n-h);this._w=(r-c)/f,this._x=(s+o)/f,this._y=.25*f,this._z=(l+d)/f}else{let f=2*Math.sqrt(1+h-n-a);this._w=(o-s)/f,this._x=(r+c)/f,this._y=(l+d)/f,this._z=.25*f}return this._onChangeCallback(),this}setFromUnitVectors(t,e){let n=t.dot(e)+1;return n<1e-8?(n=0,Math.abs(t.x)>Math.abs(t.z)?(this._x=-t.y,this._y=t.x,this._z=0,this._w=n):(this._x=0,this._y=-t.z,this._z=t.y,this._w=n)):(this._x=t.y*e.z-t.z*e.y,this._y=t.z*e.x-t.x*e.z,this._z=t.x*e.y-t.y*e.x,this._w=n),this.normalize()}angleTo(t){return 2*Math.acos(Math.abs(Jt(this.dot(t),-1,1)))}rotateTowards(t,e){let n=this.angleTo(t);if(n===0)return this;let s=Math.min(1,e/n);return this.slerp(t,s),this}identity(){return this.set(0,0,0,1)}invert(){return this.conjugate()}conjugate(){return this._x*=-1,this._y*=-1,this._z*=-1,this._onChangeCallback(),this}dot(t){return this._x*t._x+this._y*t._y+this._z*t._z+this._w*t._w}lengthSq(){return this._x*this._x+this._y*this._y+this._z*this._z+this._w*this._w}length(){return Math.sqrt(this._x*this._x+this._y*this._y+this._z*this._z+this._w*this._w)}normalize(){let t=this.length();return t===0?(this._x=0,this._y=0,this._z=0,this._w=1):(t=1/t,this._x=this._x*t,this._y=this._y*t,this._z=this._z*t,this._w=this._w*t),this._onChangeCallback(),this}multiply(t){return this.multiplyQuaternions(this,t)}premultiply(t){return this.multiplyQuaternions(t,this)}multiplyQuaternions(t,e){let n=t._x,s=t._y,r=t._z,o=t._w,a=e._x,l=e._y,c=e._z,d=e._w;return this._x=n*d+o*a+s*c-r*l,this._y=s*d+o*l+r*a-n*c,this._z=r*d+o*c+n*l-s*a,this._w=o*d-n*a-s*l-r*c,this._onChangeCallback(),this}slerp(t,e){let n=t._x,s=t._y,r=t._z,o=t._w,a=this.dot(t);a<0&&(n=-n,s=-s,r=-r,o=-o,a=-a);let l=1-e;if(a<.9995){let c=Math.acos(a),d=Math.sin(c);l=Math.sin(l*c)/d,e=Math.sin(e*c)/d,this._x=this._x*l+n*e,this._y=this._y*l+s*e,this._z=this._z*l+r*e,this._w=this._w*l+o*e,this._onChangeCallback()}else this._x=this._x*l+n*e,this._y=this._y*l+s*e,this._z=this._z*l+r*e,this._w=this._w*l+o*e,this.normalize();return this}slerpQuaternions(t,e,n){return this.copy(t).slerp(e,n)}random(){let t=2*Math.PI*Math.random(),e=2*Math.PI*Math.random(),n=Math.random(),s=Math.sqrt(1-n),r=Math.sqrt(n);return this.set(s*Math.sin(t),s*Math.cos(t),r*Math.sin(e),r*Math.cos(e))}equals(t){return t._x===this._x&&t._y===this._y&&t._z===this._z&&t._w===this._w}fromArray(t,e=0){return this._x=t[e],this._y=t[e+1],this._z=t[e+2],this._w=t[e+3],this._onChangeCallback(),this}toArray(t=[],e=0){return t[e]=this._x,t[e+1]=this._y,t[e+2]=this._z,t[e+3]=this._w,t}fromBufferAttribute(t,e){return this._x=t.getX(e),this._y=t.getY(e),this._z=t.getZ(e),this._w=t.getW(e),this._onChangeCallback(),this}toJSON(){return this.toArray()}_onChange(t){return this._onChangeCallback=t,this}_onChangeCallback(){}*[Symbol.iterator](){yield this._x,yield this._y,yield this._z,yield this._w}},I=class i{static{i.prototype.isVector3=!0}constructor(t=0,e=0,n=0){this.x=t,this.y=e,this.z=n}set(t,e,n){return n===void 0&&(n=this.z),this.x=t,this.y=e,this.z=n,this}setScalar(t){return this.x=t,this.y=t,this.z=t,this}setX(t){return this.x=t,this}setY(t){return this.y=t,this}setZ(t){return this.z=t,this}setComponent(t,e){switch(t){case 0:this.x=e;break;case 1:this.y=e;break;case 2:this.z=e;break;default:throw new Error("THREE.Vector3: index is out of range: "+t)}return this}getComponent(t){switch(t){case 0:return this.x;case 1:return this.y;case 2:return this.z;default:throw new Error("THREE.Vector3: index is out of range: "+t)}}clone(){return new this.constructor(this.x,this.y,this.z)}copy(t){return this.x=t.x,this.y=t.y,this.z=t.z,this}add(t){return this.x+=t.x,this.y+=t.y,this.z+=t.z,this}addScalar(t){return this.x+=t,this.y+=t,this.z+=t,this}addVectors(t,e){return this.x=t.x+e.x,this.y=t.y+e.y,this.z=t.z+e.z,this}addScaledVector(t,e){return this.x+=t.x*e,this.y+=t.y*e,this.z+=t.z*e,this}sub(t){return this.x-=t.x,this.y-=t.y,this.z-=t.z,this}subScalar(t){return this.x-=t,this.y-=t,this.z-=t,this}subVectors(t,e){return this.x=t.x-e.x,this.y=t.y-e.y,this.z=t.z-e.z,this}multiply(t){return this.x*=t.x,this.y*=t.y,this.z*=t.z,this}multiplyScalar(t){return this.x*=t,this.y*=t,this.z*=t,this}multiplyVectors(t,e){return this.x=t.x*e.x,this.y=t.y*e.y,this.z=t.z*e.z,this}applyEuler(t){return this.applyQuaternion(W0.setFromEuler(t))}applyAxisAngle(t,e){return this.applyQuaternion(W0.setFromAxisAngle(t,e))}applyMatrix3(t){let e=this.x,n=this.y,s=this.z,r=t.elements;return this.x=r[0]*e+r[3]*n+r[6]*s,this.y=r[1]*e+r[4]*n+r[7]*s,this.z=r[2]*e+r[5]*n+r[8]*s,this}applyNormalMatrix(t){return this.applyMatrix3(t).normalize()}applyMatrix4(t){let e=this.x,n=this.y,s=this.z,r=t.elements,o=1/(r[3]*e+r[7]*n+r[11]*s+r[15]);return this.x=(r[0]*e+r[4]*n+r[8]*s+r[12])*o,this.y=(r[1]*e+r[5]*n+r[9]*s+r[13])*o,this.z=(r[2]*e+r[6]*n+r[10]*s+r[14])*o,this}applyQuaternion(t){let e=this.x,n=this.y,s=this.z,r=t.x,o=t.y,a=t.z,l=t.w,c=2*(o*s-a*n),d=2*(a*e-r*s),h=2*(r*n-o*e);return this.x=e+l*c+o*h-a*d,this.y=n+l*d+a*c-r*h,this.z=s+l*h+r*d-o*c,this}project(t){return this.applyMatrix4(t.matrixWorldInverse).applyMatrix4(t.projectionMatrix)}unproject(t){return this.applyMatrix4(t.projectionMatrixInverse).applyMatrix4(t.matrixWorld)}transformDirection(t){let e=this.x,n=this.y,s=this.z,r=t.elements;return this.x=r[0]*e+r[4]*n+r[8]*s,this.y=r[1]*e+r[5]*n+r[9]*s,this.z=r[2]*e+r[6]*n+r[10]*s,this.normalize()}divide(t){return this.x/=t.x,this.y/=t.y,this.z/=t.z,this}divideScalar(t){return this.multiplyScalar(1/t)}min(t){return this.x=Math.min(this.x,t.x),this.y=Math.min(this.y,t.y),this.z=Math.min(this.z,t.z),this}max(t){return this.x=Math.max(this.x,t.x),this.y=Math.max(this.y,t.y),this.z=Math.max(this.z,t.z),this}clamp(t,e){return this.x=Jt(this.x,t.x,e.x),this.y=Jt(this.y,t.y,e.y),this.z=Jt(this.z,t.z,e.z),this}clampScalar(t,e){return this.x=Jt(this.x,t,e),this.y=Jt(this.y,t,e),this.z=Jt(this.z,t,e),this}clampLength(t,e){let n=this.length();return this.divideScalar(n||1).multiplyScalar(Jt(n,t,e))}floor(){return this.x=Math.floor(this.x),this.y=Math.floor(this.y),this.z=Math.floor(this.z),this}ceil(){return this.x=Math.ceil(this.x),this.y=Math.ceil(this.y),this.z=Math.ceil(this.z),this}round(){return this.x=Math.round(this.x),this.y=Math.round(this.y),this.z=Math.round(this.z),this}roundToZero(){return this.x=Math.trunc(this.x),this.y=Math.trunc(this.y),this.z=Math.trunc(this.z),this}negate(){return this.x=-this.x,this.y=-this.y,this.z=-this.z,this}dot(t){return this.x*t.x+this.y*t.y+this.z*t.z}lengthSq(){return this.x*this.x+this.y*this.y+this.z*this.z}length(){return Math.sqrt(this.x*this.x+this.y*this.y+this.z*this.z)}manhattanLength(){return Math.abs(this.x)+Math.abs(this.y)+Math.abs(this.z)}normalize(){return this.divideScalar(this.length()||1)}setLength(t){return this.normalize().multiplyScalar(t)}lerp(t,e){return this.x+=(t.x-this.x)*e,this.y+=(t.y-this.y)*e,this.z+=(t.z-this.z)*e,this}lerpVectors(t,e,n){return this.x=t.x+(e.x-t.x)*n,this.y=t.y+(e.y-t.y)*n,this.z=t.z+(e.z-t.z)*n,this}cross(t){return this.crossVectors(this,t)}crossVectors(t,e){let n=t.x,s=t.y,r=t.z,o=e.x,a=e.y,l=e.z;return this.x=s*l-r*a,this.y=r*o-n*l,this.z=n*a-s*o,this}projectOnVector(t){let e=t.lengthSq();if(e===0)return this.set(0,0,0);let n=t.dot(this)/e;return this.copy(t).multiplyScalar(n)}projectOnPlane(t){return zl.copy(this).projectOnVector(t),this.sub(zl)}reflect(t){return this.sub(zl.copy(t).multiplyScalar(2*this.dot(t)))}angleTo(t){let e=Math.sqrt(this.lengthSq()*t.lengthSq());if(e===0)return Math.PI/2;let n=this.dot(t)/e;return Math.acos(Jt(n,-1,1))}distanceTo(t){return Math.sqrt(this.distanceToSquared(t))}distanceToSquared(t){let e=this.x-t.x,n=this.y-t.y,s=this.z-t.z;return e*e+n*n+s*s}manhattanDistanceTo(t){return Math.abs(this.x-t.x)+Math.abs(this.y-t.y)+Math.abs(this.z-t.z)}setFromSpherical(t){return this.setFromSphericalCoords(t.radius,t.phi,t.theta)}setFromSphericalCoords(t,e,n){let s=Math.sin(e)*t;return this.x=s*Math.sin(n),this.y=Math.cos(e)*t,this.z=s*Math.cos(n),this}setFromCylindrical(t){return this.setFromCylindricalCoords(t.radius,t.theta,t.y)}setFromCylindricalCoords(t,e,n){return this.x=t*Math.sin(e),this.y=n,this.z=t*Math.cos(e),this}setFromMatrixPosition(t){let e=t.elements;return this.x=e[12],this.y=e[13],this.z=e[14],this}setFromMatrixScale(t){let e=this.setFromMatrixColumn(t,0).length(),n=this.setFromMatrixColumn(t,1).length(),s=this.setFromMatrixColumn(t,2).length();return this.x=e,this.y=n,this.z=s,this}setFromMatrixColumn(t,e){return this.fromArray(t.elements,e*4)}setFromMatrix3Column(t,e){return this.fromArray(t.elements,e*3)}setFromEuler(t){return this.x=t._x,this.y=t._y,this.z=t._z,this}setFromColor(t){return this.x=t.r,this.y=t.g,this.z=t.b,this}equals(t){return t.x===this.x&&t.y===this.y&&t.z===this.z}fromArray(t,e=0){return this.x=t[e],this.y=t[e+1],this.z=t[e+2],this}toArray(t=[],e=0){return t[e]=this.x,t[e+1]=this.y,t[e+2]=this.z,t}fromBufferAttribute(t,e){return this.x=t.getX(e),this.y=t.getY(e),this.z=t.getZ(e),this}random(){return this.x=Math.random(),this.y=Math.random(),this.z=Math.random(),this}randomDirection(){let t=Math.random()*Math.PI*2,e=Math.random()*2-1,n=Math.sqrt(1-e*e);return this.x=n*Math.cos(t),this.y=e,this.z=n*Math.sin(t),this}*[Symbol.iterator](){yield this.x,yield this.y,yield this.z}},zl=new I,W0=new Nn,Kt=class i{static{i.prototype.isMatrix3=!0}constructor(t,e,n,s,r,o,a,l,c){this.elements=[1,0,0,0,1,0,0,0,1],t!==void 0&&this.set(t,e,n,s,r,o,a,l,c)}set(t,e,n,s,r,o,a,l,c){let d=this.elements;return d[0]=t,d[1]=s,d[2]=a,d[3]=e,d[4]=r,d[5]=l,d[6]=n,d[7]=o,d[8]=c,this}identity(){return this.set(1,0,0,0,1,0,0,0,1),this}copy(t){let e=this.elements,n=t.elements;return e[0]=n[0],e[1]=n[1],e[2]=n[2],e[3]=n[3],e[4]=n[4],e[5]=n[5],e[6]=n[6],e[7]=n[7],e[8]=n[8],this}extractBasis(t,e,n){return t.setFromMatrix3Column(this,0),e.setFromMatrix3Column(this,1),n.setFromMatrix3Column(this,2),this}setFromMatrix4(t){let e=t.elements;return this.set(e[0],e[4],e[8],e[1],e[5],e[9],e[2],e[6],e[10]),this}multiply(t){return this.multiplyMatrices(this,t)}premultiply(t){return this.multiplyMatrices(t,this)}multiplyMatrices(t,e){let n=t.elements,s=e.elements,r=this.elements,o=n[0],a=n[3],l=n[6],c=n[1],d=n[4],h=n[7],u=n[2],f=n[5],m=n[8],y=s[0],g=s[3],p=s[6],M=s[1],E=s[4],x=s[7],_=s[2],S=s[5],A=s[8];return r[0]=o*y+a*M+l*_,r[3]=o*g+a*E+l*S,r[6]=o*p+a*x+l*A,r[1]=c*y+d*M+h*_,r[4]=c*g+d*E+h*S,r[7]=c*p+d*x+h*A,r[2]=u*y+f*M+m*_,r[5]=u*g+f*E+m*S,r[8]=u*p+f*x+m*A,this}multiplyScalar(t){let e=this.elements;return e[0]*=t,e[3]*=t,e[6]*=t,e[1]*=t,e[4]*=t,e[7]*=t,e[2]*=t,e[5]*=t,e[8]*=t,this}determinant(){let t=this.elements,e=t[0],n=t[1],s=t[2],r=t[3],o=t[4],a=t[5],l=t[6],c=t[7],d=t[8];return e*o*d-e*a*c-n*r*d+n*a*l+s*r*c-s*o*l}invert(){let t=this.elements,e=t[0],n=t[1],s=t[2],r=t[3],o=t[4],a=t[5],l=t[6],c=t[7],d=t[8],h=d*o-a*c,u=a*l-d*r,f=c*r-o*l,m=e*h+n*u+s*f;if(m===0)return this.set(0,0,0,0,0,0,0,0,0);let y=1/m;return t[0]=h*y,t[1]=(s*c-d*n)*y,t[2]=(a*n-s*o)*y,t[3]=u*y,t[4]=(d*e-s*l)*y,t[5]=(s*r-a*e)*y,t[6]=f*y,t[7]=(n*l-c*e)*y,t[8]=(o*e-n*r)*y,this}transpose(){let t,e=this.elements;return t=e[1],e[1]=e[3],e[3]=t,t=e[2],e[2]=e[6],e[6]=t,t=e[5],e[5]=e[7],e[7]=t,this}getNormalMatrix(t){return this.setFromMatrix4(t).invert().transpose()}transposeIntoArray(t){let e=this.elements;return t[0]=e[0],t[1]=e[3],t[2]=e[6],t[3]=e[1],t[4]=e[4],t[5]=e[7],t[6]=e[2],t[7]=e[5],t[8]=e[8],this}setUvTransform(t,e,n,s,r,o,a){let l=Math.cos(r),c=Math.sin(r);return this.set(n*l,n*c,-n*(l*o+c*a)+o+t,-s*c,s*l,-s*(-c*o+l*a)+a+e,0,0,1),this}scale(t,e){return Ui("Matrix3: .scale() is deprecated. Use .makeScale() instead."),this.premultiply(kl.makeScale(t,e)),this}rotate(t){return Ui("Matrix3: .rotate() is deprecated. Use .makeRotation() instead."),this.premultiply(kl.makeRotation(-t)),this}translate(t,e){return Ui("Matrix3: .translate() is deprecated. Use .makeTranslation() instead."),this.premultiply(kl.makeTranslation(t,e)),this}makeTranslation(t,e){return t.isVector2?this.set(1,0,t.x,0,1,t.y,0,0,1):this.set(1,0,t,0,1,e,0,0,1),this}makeRotation(t){let e=Math.cos(t),n=Math.sin(t);return this.set(e,-n,0,n,e,0,0,0,1),this}makeScale(t,e){return this.set(t,0,0,0,e,0,0,0,1),this}equals(t){let e=this.elements,n=t.elements;for(let s=0;s<9;s++)if(e[s]!==n[s])return!1;return!0}fromArray(t,e=0){for(let n=0;n<9;n++)this.elements[n]=t[n+e];return this}toArray(t=[],e=0){let n=this.elements;return t[e]=n[0],t[e+1]=n[1],t[e+2]=n[2],t[e+3]=n[3],t[e+4]=n[4],t[e+5]=n[5],t[e+6]=n[6],t[e+7]=n[7],t[e+8]=n[8],t}clone(){return new this.constructor().fromArray(this.elements)}},kl=new Kt,X0=new Kt().set(.4123908,.3575843,.1804808,.212639,.7151687,.0721923,.0193308,.1191948,.9505322),q0=new Kt().set(3.2409699,-1.5373832,-.4986108,-.9692436,1.8759675,.0415551,.0556301,-.203977,1.0569715);function uf(){let i={enabled:!0,workingColorSpace:dr,spaces:{},convert:function(s,r,o){return this.enabled===!1||r===o||!r||!o||(this.spaces[r].transfer===he&&(s.r=ei(s.r),s.g=ei(s.g),s.b=ei(s.b)),this.spaces[r].primaries!==this.spaces[o].primaries&&(s.applyMatrix3(this.spaces[r].toXYZ),s.applyMatrix3(this.spaces[o].fromXYZ)),this.spaces[o].transfer===he&&(s.r=ms(s.r),s.g=ms(s.g),s.b=ms(s.b))),s},workingToColorSpace:function(s,r){return this.convert(s,this.workingColorSpace,r)},colorSpaceToWorking:function(s,r){return this.convert(s,r,this.workingColorSpace)},getPrimaries:function(s){return this.spaces[s].primaries},getTransfer:function(s){return s===En?fr:this.spaces[s].transfer},getToneMappingMode:function(s){return this.spaces[s].outputColorSpaceConfig.toneMappingMode||"standard"},getLuminanceCoefficients:function(s,r=this.workingColorSpace){return s.fromArray(this.spaces[r].luminanceCoefficients)},define:function(s){Object.assign(this.spaces,s)},_getMatrix:function(s,r,o){return s.copy(this.spaces[r].toXYZ).multiply(this.spaces[o].fromXYZ)},_getDrawingBufferColorSpace:function(s){return this.spaces[s].outputColorSpaceConfig.drawingBufferColorSpace},_getUnpackColorSpace:function(s=this.workingColorSpace){return this.spaces[s].workingColorSpaceConfig.unpackColorSpace},fromWorkingColorSpace:function(s,r){return Ui("ColorManagement: .fromWorkingColorSpace() has been renamed to .workingToColorSpace()."),i.workingToColorSpace(s,r)},toWorkingColorSpace:function(s,r){return Ui("ColorManagement: .toWorkingColorSpace() has been renamed to .colorSpaceToWorking()."),i.colorSpaceToWorking(s,r)}},t=[.64,.33,.3,.6,.15,.06],e=[.2126,.7152,.0722],n=[.3127,.329];return i.define({[dr]:{primaries:t,whitePoint:n,transfer:fr,toXYZ:X0,fromXYZ:q0,luminanceCoefficients:e,workingColorSpaceConfig:{unpackColorSpace:we},outputColorSpaceConfig:{drawingBufferColorSpace:we}},[we]:{primaries:t,whitePoint:n,transfer:he,toXYZ:X0,fromXYZ:q0,luminanceCoefficients:e,outputColorSpaceConfig:{drawingBufferColorSpace:we}}}),i}var ie=uf();function ei(i){return i<.04045?i*.0773993808:Math.pow(i*.9478672986+.0521327014,2.4)}function ms(i){return i<.0031308?i*12.92:1.055*Math.pow(i,.41666)-.055}var $i,ea=class{static getDataURL(t,e="image/png"){if(/^data:/i.test(t.src)||typeof HTMLCanvasElement>"u")return t.src;let n;if(t instanceof HTMLCanvasElement)n=t;else{$i===void 0&&($i=ys("canvas")),$i.width=t.width,$i.height=t.height;let s=$i.getContext("2d");t instanceof ImageData?s.putImageData(t,0,0):s.drawImage(t,0,0,t.width,t.height),n=$i}return n.toDataURL(e)}static sRGBToLinear(t){if(typeof HTMLImageElement<"u"&&t instanceof HTMLImageElement||typeof HTMLCanvasElement<"u"&&t instanceof HTMLCanvasElement||typeof ImageBitmap<"u"&&t instanceof ImageBitmap){let e=ys("canvas");e.width=t.width,e.height=t.height;let n=e.getContext("2d");n.drawImage(t,0,0,t.width,t.height);let s=n.getImageData(0,0,t.width,t.height),r=s.data;for(let o=0;o<r.length;o++)r[o]=ei(r[o]/255)*255;return n.putImageData(s,0,0),e}else if(t.data){let e=t.data.slice(0);for(let n=0;n<e.length;n++)e instanceof Uint8Array||e instanceof Uint8ClampedArray?e[n]=Math.floor(ei(e[n]/255)*255):e[n]=ei(e[n]);return{data:e,width:t.width,height:t.height}}else return Yt("ImageUtils.sRGBToLinear(): Unsupported image type. No color space conversion applied."),t}},hf=0,bs=class{constructor(t=null){this.isTextureSource=!0,Object.defineProperty(this,"id",{value:hf++}),this.uuid=Ln(),this.data=t,this.dataReady=!0,this.version=0}getSize(t){let e=this.data;return typeof HTMLVideoElement<"u"&&e instanceof HTMLVideoElement?t.set(e.videoWidth,e.videoHeight,0):typeof VideoFrame<"u"&&e instanceof VideoFrame?t.set(e.displayWidth,e.displayHeight,0):e!==null?t.set(e.width,e.height,e.depth||0):t.set(0,0,0),t}set needsUpdate(t){t===!0&&this.version++}toJSON(t){let e=t===void 0||typeof t=="string";if(!e&&t.images[this.uuid]!==void 0)return t.images[this.uuid];let n={uuid:this.uuid,url:""},s=this.data;if(s!==null){let r;if(Array.isArray(s)){r=[];for(let o=0,a=s.length;o<a;o++)s[o].isDataTexture?r.push(Hl(s[o].image)):r.push(Hl(s[o]))}else r=Hl(s);n.url=r}return e||(t.images[this.uuid]=n),n}};function Hl(i){return typeof HTMLImageElement<"u"&&i instanceof HTMLImageElement||typeof HTMLCanvasElement<"u"&&i instanceof HTMLCanvasElement||typeof ImageBitmap<"u"&&i instanceof ImageBitmap?ea.getDataURL(i):i.data?{data:Array.from(i.data),width:i.width,height:i.height,type:i.data.constructor.name}:(Yt("Texture: Unable to serialize Texture."),{})}var df=0,Vl=new I,We=class i extends Un{constructor(t=i.DEFAULT_IMAGE,e=i.DEFAULT_MAPPING,n=In,s=In,r=Ne,o=Gn,a=pn,l=en,c=i.DEFAULT_ANISOTROPY,d=En){super(),this.isTexture=!0,Object.defineProperty(this,"id",{value:df++}),this.uuid=Ln(),this.name="",this.source=new bs(t),this.mipmaps=[],this.mapping=e,this.channel=0,this.wrapS=n,this.wrapT=s,this.magFilter=r,this.minFilter=o,this.anisotropy=c,this.format=a,this.internalFormat=null,this.type=l,this.offset=new at(0,0),this.repeat=new at(1,1),this.center=new at(0,0),this.rotation=0,this.matrixAutoUpdate=!0,this.matrix=new Kt,this.generateMipmaps=!0,this.premultiplyAlpha=!1,this.flipY=!0,this.unpackAlignment=4,this.colorSpace=d,this.userData={},this.updateRanges=[],this.version=0,this.onUpdate=null,this.renderTarget=null,this.isRenderTargetTexture=!1,this.isArrayTexture=!!(t&&t.depth&&t.depth>1),this.pmremVersion=0,this.normalized=!1}get width(){return this.source.getSize(Vl).x}get height(){return this.source.getSize(Vl).y}get depth(){return this.source.getSize(Vl).z}get image(){return this.source.data}set image(t){this.source.data=t}updateMatrix(){this.matrix.setUvTransform(this.offset.x,this.offset.y,this.repeat.x,this.repeat.y,this.rotation,this.center.x,this.center.y)}addUpdateRange(t,e){this.updateRanges.push({start:t,count:e})}clearUpdateRanges(){this.updateRanges.length=0}clone(){return new this.constructor().copy(this)}copy(t){return this.name=t.name,this.source=t.source,this.mipmaps=t.mipmaps.slice(0),this.mapping=t.mapping,this.channel=t.channel,this.wrapS=t.wrapS,this.wrapT=t.wrapT,this.magFilter=t.magFilter,this.minFilter=t.minFilter,this.anisotropy=t.anisotropy,this.format=t.format,this.internalFormat=t.internalFormat,this.type=t.type,this.normalized=t.normalized,this.offset.copy(t.offset),this.repeat.copy(t.repeat),this.center.copy(t.center),this.rotation=t.rotation,this.matrixAutoUpdate=t.matrixAutoUpdate,this.matrix.copy(t.matrix),this.generateMipmaps=t.generateMipmaps,this.premultiplyAlpha=t.premultiplyAlpha,this.flipY=t.flipY,this.unpackAlignment=t.unpackAlignment,this.colorSpace=t.colorSpace,this.renderTarget=t.renderTarget,this.isRenderTargetTexture=t.isRenderTargetTexture,this.isArrayTexture=t.isArrayTexture,this.userData=JSON.parse(JSON.stringify(t.userData)),this.needsUpdate=!0,this}setValues(t){for(let e in t){let n=t[e];if(n===void 0){Yt(`Texture.setValues(): parameter '${e}' has value of undefined.`);continue}let s=this[e];if(s===void 0){Yt(`Texture.setValues(): property '${e}' does not exist.`);continue}s&&n&&s.isVector2&&n.isVector2||s&&n&&s.isVector3&&n.isVector3||s&&n&&s.isMatrix3&&n.isMatrix3?s.copy(n):this[e]=n}}toJSON(t){let e=t===void 0||typeof t=="string";if(!e&&t.textures[this.uuid]!==void 0)return t.textures[this.uuid];let n={metadata:{version:4.7,type:"Texture",generator:"Texture.toJSON"},uuid:this.uuid,name:this.name,image:this.source.toJSON(t).uuid,mapping:this.mapping,channel:this.channel,repeat:[this.repeat.x,this.repeat.y],offset:[this.offset.x,this.offset.y],center:[this.center.x,this.center.y],rotation:this.rotation,wrap:[this.wrapS,this.wrapT],format:this.format,internalFormat:this.internalFormat,type:this.type,normalized:this.normalized,colorSpace:this.colorSpace,minFilter:this.minFilter,magFilter:this.magFilter,anisotropy:this.anisotropy,flipY:this.flipY,generateMipmaps:this.generateMipmaps,premultiplyAlpha:this.premultiplyAlpha,unpackAlignment:this.unpackAlignment};return Object.keys(this.userData).length>0&&(n.userData=this.userData),e||(t.textures[this.uuid]=n),n}dispose(){this.dispatchEvent({type:"dispose"})}transformUv(t){if(this.mapping!==Uc)return t;if(t.applyMatrix3(this.matrix),t.x<0||t.x>1)switch(this.wrapS){case pi:t.x=t.x-Math.floor(t.x);break;case In:t.x=t.x<0?0:1;break;case Qo:Math.abs(Math.floor(t.x)%2)===1?t.x=Math.ceil(t.x)-t.x:t.x=t.x-Math.floor(t.x);break}if(t.y<0||t.y>1)switch(this.wrapT){case pi:t.y=t.y-Math.floor(t.y);break;case In:t.y=t.y<0?0:1;break;case Qo:Math.abs(Math.floor(t.y)%2)===1?t.y=Math.ceil(t.y)-t.y:t.y=t.y-Math.floor(t.y);break}return this.flipY&&(t.y=1-t.y),t}set needsUpdate(t){t===!0&&(this.version++,this.source.needsUpdate=!0)}set needsPMREMUpdate(t){t===!0&&this.pmremVersion++}};We.DEFAULT_IMAGE=null;We.DEFAULT_MAPPING=Uc;We.DEFAULT_ANISOTROPY=1;var oe=class i{static{i.prototype.isVector4=!0}constructor(t=0,e=0,n=0,s=1){this.x=t,this.y=e,this.z=n,this.w=s}get width(){return this.z}set width(t){this.z=t}get height(){return this.w}set height(t){this.w=t}set(t,e,n,s){return this.x=t,this.y=e,this.z=n,this.w=s,this}setScalar(t){return this.x=t,this.y=t,this.z=t,this.w=t,this}setX(t){return this.x=t,this}setY(t){return this.y=t,this}setZ(t){return this.z=t,this}setW(t){return this.w=t,this}setComponent(t,e){switch(t){case 0:this.x=e;break;case 1:this.y=e;break;case 2:this.z=e;break;case 3:this.w=e;break;default:throw new Error("THREE.Vector4: index is out of range: "+t)}return this}getComponent(t){switch(t){case 0:return this.x;case 1:return this.y;case 2:return this.z;case 3:return this.w;default:throw new Error("THREE.Vector4: index is out of range: "+t)}}clone(){return new this.constructor(this.x,this.y,this.z,this.w)}copy(t){return this.x=t.x,this.y=t.y,this.z=t.z,this.w=t.w!==void 0?t.w:1,this}add(t){return this.x+=t.x,this.y+=t.y,this.z+=t.z,this.w+=t.w,this}addScalar(t){return this.x+=t,this.y+=t,this.z+=t,this.w+=t,this}addVectors(t,e){return this.x=t.x+e.x,this.y=t.y+e.y,this.z=t.z+e.z,this.w=t.w+e.w,this}addScaledVector(t,e){return this.x+=t.x*e,this.y+=t.y*e,this.z+=t.z*e,this.w+=t.w*e,this}sub(t){return this.x-=t.x,this.y-=t.y,this.z-=t.z,this.w-=t.w,this}subScalar(t){return this.x-=t,this.y-=t,this.z-=t,this.w-=t,this}subVectors(t,e){return this.x=t.x-e.x,this.y=t.y-e.y,this.z=t.z-e.z,this.w=t.w-e.w,this}multiply(t){return this.x*=t.x,this.y*=t.y,this.z*=t.z,this.w*=t.w,this}multiplyScalar(t){return this.x*=t,this.y*=t,this.z*=t,this.w*=t,this}applyMatrix4(t){let e=this.x,n=this.y,s=this.z,r=this.w,o=t.elements;return this.x=o[0]*e+o[4]*n+o[8]*s+o[12]*r,this.y=o[1]*e+o[5]*n+o[9]*s+o[13]*r,this.z=o[2]*e+o[6]*n+o[10]*s+o[14]*r,this.w=o[3]*e+o[7]*n+o[11]*s+o[15]*r,this}divide(t){return this.x/=t.x,this.y/=t.y,this.z/=t.z,this.w/=t.w,this}divideScalar(t){return this.multiplyScalar(1/t)}setAxisAngleFromQuaternion(t){this.w=2*Math.acos(t.w);let e=Math.sqrt(1-t.w*t.w);return e<1e-4?(this.x=1,this.y=0,this.z=0):(this.x=t.x/e,this.y=t.y/e,this.z=t.z/e),this}setAxisAngleFromRotationMatrix(t){let e,n,s,r,l=t.elements,c=l[0],d=l[4],h=l[8],u=l[1],f=l[5],m=l[9],y=l[2],g=l[6],p=l[10];if(Math.abs(d-u)<.01&&Math.abs(h-y)<.01&&Math.abs(m-g)<.01){if(Math.abs(d+u)<.1&&Math.abs(h+y)<.1&&Math.abs(m+g)<.1&&Math.abs(c+f+p-3)<.1)return this.set(1,0,0,0),this;e=Math.PI;let E=(c+1)/2,x=(f+1)/2,_=(p+1)/2,S=(d+u)/4,A=(h+y)/4,b=(m+g)/4;return E>x&&E>_?E<.01?(n=0,s=.707106781,r=.707106781):(n=Math.sqrt(E),s=S/n,r=A/n):x>_?x<.01?(n=.707106781,s=0,r=.707106781):(s=Math.sqrt(x),n=S/s,r=b/s):_<.01?(n=.707106781,s=.707106781,r=0):(r=Math.sqrt(_),n=A/r,s=b/r),this.set(n,s,r,e),this}let M=Math.sqrt((g-m)*(g-m)+(h-y)*(h-y)+(u-d)*(u-d));return Math.abs(M)<.001&&(M=1),this.x=(g-m)/M,this.y=(h-y)/M,this.z=(u-d)/M,this.w=Math.acos((c+f+p-1)/2),this}setFromMatrixPosition(t){let e=t.elements;return this.x=e[12],this.y=e[13],this.z=e[14],this.w=e[15],this}min(t){return this.x=Math.min(this.x,t.x),this.y=Math.min(this.y,t.y),this.z=Math.min(this.z,t.z),this.w=Math.min(this.w,t.w),this}max(t){return this.x=Math.max(this.x,t.x),this.y=Math.max(this.y,t.y),this.z=Math.max(this.z,t.z),this.w=Math.max(this.w,t.w),this}clamp(t,e){return this.x=Jt(this.x,t.x,e.x),this.y=Jt(this.y,t.y,e.y),this.z=Jt(this.z,t.z,e.z),this.w=Jt(this.w,t.w,e.w),this}clampScalar(t,e){return this.x=Jt(this.x,t,e),this.y=Jt(this.y,t,e),this.z=Jt(this.z,t,e),this.w=Jt(this.w,t,e),this}clampLength(t,e){let n=this.length();return this.divideScalar(n||1).multiplyScalar(Jt(n,t,e))}floor(){return this.x=Math.floor(this.x),this.y=Math.floor(this.y),this.z=Math.floor(this.z),this.w=Math.floor(this.w),this}ceil(){return this.x=Math.ceil(this.x),this.y=Math.ceil(this.y),this.z=Math.ceil(this.z),this.w=Math.ceil(this.w),this}round(){return this.x=Math.round(this.x),this.y=Math.round(this.y),this.z=Math.round(this.z),this.w=Math.round(this.w),this}roundToZero(){return this.x=Math.trunc(this.x),this.y=Math.trunc(this.y),this.z=Math.trunc(this.z),this.w=Math.trunc(this.w),this}negate(){return this.x=-this.x,this.y=-this.y,this.z=-this.z,this.w=-this.w,this}dot(t){return this.x*t.x+this.y*t.y+this.z*t.z+this.w*t.w}lengthSq(){return this.x*this.x+this.y*this.y+this.z*this.z+this.w*this.w}length(){return Math.sqrt(this.x*this.x+this.y*this.y+this.z*this.z+this.w*this.w)}manhattanLength(){return Math.abs(this.x)+Math.abs(this.y)+Math.abs(this.z)+Math.abs(this.w)}normalize(){return this.divideScalar(this.length()||1)}setLength(t){return this.normalize().multiplyScalar(t)}lerp(t,e){return this.x+=(t.x-this.x)*e,this.y+=(t.y-this.y)*e,this.z+=(t.z-this.z)*e,this.w+=(t.w-this.w)*e,this}lerpVectors(t,e,n){return this.x=t.x+(e.x-t.x)*n,this.y=t.y+(e.y-t.y)*n,this.z=t.z+(e.z-t.z)*n,this.w=t.w+(e.w-t.w)*n,this}equals(t){return t.x===this.x&&t.y===this.y&&t.z===this.z&&t.w===this.w}fromArray(t,e=0){return this.x=t[e],this.y=t[e+1],this.z=t[e+2],this.w=t[e+3],this}toArray(t=[],e=0){return t[e]=this.x,t[e+1]=this.y,t[e+2]=this.z,t[e+3]=this.w,t}fromBufferAttribute(t,e){return this.x=t.getX(e),this.y=t.getY(e),this.z=t.getZ(e),this.w=t.getW(e),this}random(){return this.x=Math.random(),this.y=Math.random(),this.z=Math.random(),this.w=Math.random(),this}*[Symbol.iterator](){yield this.x,yield this.y,yield this.z,yield this.w}},na=class extends Un{constructor(t=1,e=1,n={}){super(),n=Object.assign({generateMipmaps:!1,internalFormat:null,minFilter:Ne,depthBuffer:!0,stencilBuffer:!1,resolveColorBuffer:!0,resolveDepthBuffer:!0,resolveStencilBuffer:!0,storeMultisampledColorBuffer:!0,storeMultisampledDepthBuffer:!0,storeMultisampledStencilBuffer:!0,depthTexture:null,samples:0,count:1,depth:1,multiview:!1,useArrayDepthTexture:!1},n),this.isRenderTarget=!0,this.width=t,this.height=e,this.depth=n.depth,this.scissor=new oe(0,0,t,e),this.scissorTest=!1,this.viewport=new oe(0,0,t,e),this.textures=[];let s={width:t,height:e,depth:n.depth},r=new We(s),o=n.count;for(let a=0;a<o;a++)this.textures[a]=r.clone(),this.textures[a].isRenderTargetTexture=!0,this.textures[a].renderTarget=this;this._setTextureOptions(n),this.depthBuffer=n.depthBuffer,this.stencilBuffer=n.stencilBuffer,this.resolveColorBuffer=n.resolveColorBuffer,this.resolveDepthBuffer=n.resolveDepthBuffer,this.resolveStencilBuffer=n.resolveStencilBuffer,this.storeMultisampledColorBuffer=n.storeMultisampledColorBuffer,this.storeMultisampledDepthBuffer=n.storeMultisampledDepthBuffer,this.storeMultisampledStencilBuffer=n.storeMultisampledStencilBuffer,this._depthTexture=null,this.depthTexture=n.depthTexture,this.samples=n.samples,this.multiview=n.multiview,this.useArrayDepthTexture=n.useArrayDepthTexture}_setTextureOptions(t={}){let e={minFilter:Ne,generateMipmaps:!1,flipY:!1,internalFormat:null};t.mapping!==void 0&&(e.mapping=t.mapping),t.wrapS!==void 0&&(e.wrapS=t.wrapS),t.wrapT!==void 0&&(e.wrapT=t.wrapT),t.wrapR!==void 0&&(e.wrapR=t.wrapR),t.magFilter!==void 0&&(e.magFilter=t.magFilter),t.minFilter!==void 0&&(e.minFilter=t.minFilter),t.format!==void 0&&(e.format=t.format),t.type!==void 0&&(e.type=t.type),t.anisotropy!==void 0&&(e.anisotropy=t.anisotropy),t.colorSpace!==void 0&&(e.colorSpace=t.colorSpace),t.flipY!==void 0&&(e.flipY=t.flipY),t.generateMipmaps!==void 0&&(e.generateMipmaps=t.generateMipmaps),t.internalFormat!==void 0&&(e.internalFormat=t.internalFormat);for(let n=0;n<this.textures.length;n++)this.textures[n].setValues(e)}get texture(){return this.textures[0]}set texture(t){this.textures[0]=t}set depthTexture(t){this._depthTexture!==null&&this._depthTexture.renderTarget===this&&(this._depthTexture.renderTarget=null),t!==null&&t.renderTarget===null&&(t.renderTarget=this),this._depthTexture=t}get depthTexture(){return this._depthTexture}setSize(t,e,n=1){if(this.width!==t||this.height!==e||this.depth!==n){this.width=t,this.height=e,this.depth=n;for(let s=0,r=this.textures.length;s<r;s++)this.textures[s].image.width=t,this.textures[s].image.height=e,this.textures[s].image.depth=n,this.textures[s].isData3DTexture!==!0&&(this.textures[s].isArrayTexture=this.textures[s].image.depth>1);this.dispose()}this.viewport.set(0,0,t,e),this.scissor.set(0,0,t,e)}clone(){return new this.constructor().copy(this)}copy(t){this.width=t.width,this.height=t.height,this.depth=t.depth,this.scissor.copy(t.scissor),this.scissorTest=t.scissorTest,this.viewport.copy(t.viewport),this.textures.length=0;for(let e=0,n=t.textures.length;e<n;e++){this.textures[e]=t.textures[e].clone(),this.textures[e].isRenderTargetTexture=!0,this.textures[e].renderTarget=this;let s=Object.assign({},t.textures[e].image);this.textures[e].source=new bs(s)}if(this.depthBuffer=t.depthBuffer,this.stencilBuffer=t.stencilBuffer,this.resolveColorBuffer=t.resolveColorBuffer,this.resolveDepthBuffer=t.resolveDepthBuffer,this.resolveStencilBuffer=t.resolveStencilBuffer,this.storeMultisampledColorBuffer=t.storeMultisampledColorBuffer,this.storeMultisampledDepthBuffer=t.storeMultisampledDepthBuffer,this.storeMultisampledStencilBuffer=t.storeMultisampledStencilBuffer,t.depthTexture!==null)if(t.depthTexture.renderTarget===t){let e=t.depthTexture.clone();e.renderTarget=null,this.depthTexture=e}else this.depthTexture=t.depthTexture;return this.samples=t.samples,this.multiview=t.multiview,this.useArrayDepthTexture=t.useArrayDepthTexture,this}dispose(){this.dispatchEvent({type:"dispose"})}},Te=class extends na{constructor(t=1,e=1,n={}){super(t,e,n),this.isWebGLRenderTarget=!0}},mr=class extends We{constructor(t=null,e=1,n=1,s=1){super(null),this.isDataArrayTexture=!0,this.image={data:t,width:e,height:n,depth:s},this.magFilter=De,this.minFilter=De,this.wrapR=In,this.generateMipmaps=!1,this.flipY=!1,this.unpackAlignment=1,this.layerUpdates=new Set}copy(t){return super.copy(t),this.wrapR=t.wrapR,this}addLayerUpdate(t){this.layerUpdates.add(t)}clearLayerUpdates(){this.layerUpdates.clear()}};var ia=class extends We{constructor(t=null,e=1,n=1,s=1){super(null),this.isData3DTexture=!0,this.image={data:t,width:e,height:n,depth:s},this.magFilter=De,this.minFilter=De,this.wrapR=In,this.generateMipmaps=!1,this.flipY=!1,this.unpackAlignment=1}copy(t){return super.copy(t),this.wrapR=t.wrapR,this}};var re=class i{static{i.prototype.isMatrix4=!0}constructor(t,e,n,s,r,o,a,l,c,d,h,u,f,m,y,g){this.elements=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],t!==void 0&&this.set(t,e,n,s,r,o,a,l,c,d,h,u,f,m,y,g)}set(t,e,n,s,r,o,a,l,c,d,h,u,f,m,y,g){let p=this.elements;return p[0]=t,p[4]=e,p[8]=n,p[12]=s,p[1]=r,p[5]=o,p[9]=a,p[13]=l,p[2]=c,p[6]=d,p[10]=h,p[14]=u,p[3]=f,p[7]=m,p[11]=y,p[15]=g,this}identity(){return this.set(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1),this}clone(){return new i().fromArray(this.elements)}copy(t){let e=this.elements,n=t.elements;return e[0]=n[0],e[1]=n[1],e[2]=n[2],e[3]=n[3],e[4]=n[4],e[5]=n[5],e[6]=n[6],e[7]=n[7],e[8]=n[8],e[9]=n[9],e[10]=n[10],e[11]=n[11],e[12]=n[12],e[13]=n[13],e[14]=n[14],e[15]=n[15],this}copyPosition(t){let e=this.elements,n=t.elements;return e[12]=n[12],e[13]=n[13],e[14]=n[14],this}setFromMatrix3(t){let e=t.elements;return this.set(e[0],e[3],e[6],0,e[1],e[4],e[7],0,e[2],e[5],e[8],0,0,0,0,1),this}extractBasis(t,e,n){return this.determinantAffine()===0?(t.set(1,0,0),e.set(0,1,0),n.set(0,0,1),this):(t.setFromMatrixColumn(this,0),e.setFromMatrixColumn(this,1),n.setFromMatrixColumn(this,2),this)}makeBasis(t,e,n){return this.set(t.x,e.x,n.x,0,t.y,e.y,n.y,0,t.z,e.z,n.z,0,0,0,0,1),this}extractRotation(t){if(t.determinantAffine()===0)return this.identity();let e=this.elements,n=t.elements,s=1/Zi.setFromMatrixColumn(t,0).length(),r=1/Zi.setFromMatrixColumn(t,1).length(),o=1/Zi.setFromMatrixColumn(t,2).length();return e[0]=n[0]*s,e[1]=n[1]*s,e[2]=n[2]*s,e[3]=0,e[4]=n[4]*r,e[5]=n[5]*r,e[6]=n[6]*r,e[7]=0,e[8]=n[8]*o,e[9]=n[9]*o,e[10]=n[10]*o,e[11]=0,e[12]=0,e[13]=0,e[14]=0,e[15]=1,this}makeRotationFromEuler(t){let e=this.elements,n=t.x,s=t.y,r=t.z,o=Math.cos(n),a=Math.sin(n),l=Math.cos(s),c=Math.sin(s),d=Math.cos(r),h=Math.sin(r);if(t.order==="XYZ"){let u=o*d,f=o*h,m=a*d,y=a*h;e[0]=l*d,e[4]=-l*h,e[8]=c,e[1]=f+m*c,e[5]=u-y*c,e[9]=-a*l,e[2]=y-u*c,e[6]=m+f*c,e[10]=o*l}else if(t.order==="YXZ"){let u=l*d,f=l*h,m=c*d,y=c*h;e[0]=u+y*a,e[4]=m*a-f,e[8]=o*c,e[1]=o*h,e[5]=o*d,e[9]=-a,e[2]=f*a-m,e[6]=y+u*a,e[10]=o*l}else if(t.order==="ZXY"){let u=l*d,f=l*h,m=c*d,y=c*h;e[0]=u-y*a,e[4]=-o*h,e[8]=m+f*a,e[1]=f+m*a,e[5]=o*d,e[9]=y-u*a,e[2]=-o*c,e[6]=a,e[10]=o*l}else if(t.order==="ZYX"){let u=o*d,f=o*h,m=a*d,y=a*h;e[0]=l*d,e[4]=m*c-f,e[8]=u*c+y,e[1]=l*h,e[5]=y*c+u,e[9]=f*c-m,e[2]=-c,e[6]=a*l,e[10]=o*l}else if(t.order==="YZX"){let u=o*l,f=o*c,m=a*l,y=a*c;e[0]=l*d,e[4]=y-u*h,e[8]=m*h+f,e[1]=h,e[5]=o*d,e[9]=-a*d,e[2]=-c*d,e[6]=f*h+m,e[10]=u-y*h}else if(t.order==="XZY"){let u=o*l,f=o*c,m=a*l,y=a*c;e[0]=l*d,e[4]=-h,e[8]=c*d,e[1]=u*h+y,e[5]=o*d,e[9]=f*h-m,e[2]=m*h-f,e[6]=a*d,e[10]=y*h+u}return e[3]=0,e[7]=0,e[11]=0,e[12]=0,e[13]=0,e[14]=0,e[15]=1,this}makeRotationFromQuaternion(t){return this.compose(ff,t,pf)}lookAt(t,e,n){let s=this.elements;return sn.subVectors(t,e),sn.lengthSq()===0&&(sn.z=1),sn.normalize(),ci.crossVectors(n,sn),ci.lengthSq()===0&&(Math.abs(n.z)===1?sn.x+=1e-4:sn.z+=1e-4,sn.normalize(),ci.crossVectors(n,sn)),ci.normalize(),po.crossVectors(sn,ci),s[0]=ci.x,s[4]=po.x,s[8]=sn.x,s[1]=ci.y,s[5]=po.y,s[9]=sn.y,s[2]=ci.z,s[6]=po.z,s[10]=sn.z,this}multiply(t){return this.multiplyMatrices(this,t)}premultiply(t){return this.multiplyMatrices(t,this)}multiplyMatrices(t,e){let n=t.elements,s=e.elements,r=this.elements,o=n[0],a=n[4],l=n[8],c=n[12],d=n[1],h=n[5],u=n[9],f=n[13],m=n[2],y=n[6],g=n[10],p=n[14],M=n[3],E=n[7],x=n[11],_=n[15],S=s[0],A=s[4],b=s[8],T=s[12],C=s[1],N=s[5],F=s[9],z=s[13],L=s[2],V=s[6],$=s[10],J=s[14],rt=s[3],k=s[7],Z=s[11],U=s[15];return r[0]=o*S+a*C+l*L+c*rt,r[4]=o*A+a*N+l*V+c*k,r[8]=o*b+a*F+l*$+c*Z,r[12]=o*T+a*z+l*J+c*U,r[1]=d*S+h*C+u*L+f*rt,r[5]=d*A+h*N+u*V+f*k,r[9]=d*b+h*F+u*$+f*Z,r[13]=d*T+h*z+u*J+f*U,r[2]=m*S+y*C+g*L+p*rt,r[6]=m*A+y*N+g*V+p*k,r[10]=m*b+y*F+g*$+p*Z,r[14]=m*T+y*z+g*J+p*U,r[3]=M*S+E*C+x*L+_*rt,r[7]=M*A+E*N+x*V+_*k,r[11]=M*b+E*F+x*$+_*Z,r[15]=M*T+E*z+x*J+_*U,this}multiplyScalar(t){let e=this.elements;return e[0]*=t,e[4]*=t,e[8]*=t,e[12]*=t,e[1]*=t,e[5]*=t,e[9]*=t,e[13]*=t,e[2]*=t,e[6]*=t,e[10]*=t,e[14]*=t,e[3]*=t,e[7]*=t,e[11]*=t,e[15]*=t,this}determinant(){let t=this.elements,e=t[0],n=t[4],s=t[8],r=t[12],o=t[1],a=t[5],l=t[9],c=t[13],d=t[2],h=t[6],u=t[10],f=t[14],m=t[3],y=t[7],g=t[11],p=t[15],M=l*f-c*u,E=a*f-c*h,x=a*u-l*h,_=o*f-c*d,S=o*u-l*d,A=o*h-a*d;return e*(y*M-g*E+p*x)-n*(m*M-g*_+p*S)+s*(m*E-y*_+p*A)-r*(m*x-y*S+g*A)}determinantAffine(){let t=this.elements,e=t[0],n=t[4],s=t[8],r=t[1],o=t[5],a=t[9],l=t[2],c=t[6],d=t[10];return e*(o*d-a*c)-n*(r*d-a*l)+s*(r*c-o*l)}transpose(){let t=this.elements,e;return e=t[1],t[1]=t[4],t[4]=e,e=t[2],t[2]=t[8],t[8]=e,e=t[6],t[6]=t[9],t[9]=e,e=t[3],t[3]=t[12],t[12]=e,e=t[7],t[7]=t[13],t[13]=e,e=t[11],t[11]=t[14],t[14]=e,this}setPosition(t,e,n){let s=this.elements;return t.isVector3?(s[12]=t.x,s[13]=t.y,s[14]=t.z):(s[12]=t,s[13]=e,s[14]=n),this}invert(){let t=this.elements,e=t[0],n=t[1],s=t[2],r=t[3],o=t[4],a=t[5],l=t[6],c=t[7],d=t[8],h=t[9],u=t[10],f=t[11],m=t[12],y=t[13],g=t[14],p=t[15],M=e*a-n*o,E=e*l-s*o,x=e*c-r*o,_=n*l-s*a,S=n*c-r*a,A=s*c-r*l,b=d*y-h*m,T=d*g-u*m,C=d*p-f*m,N=h*g-u*y,F=h*p-f*y,z=u*p-f*g,L=M*z-E*F+x*N+_*C-S*T+A*b;if(L===0)return this.set(0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0);let V=1/L;return t[0]=(a*z-l*F+c*N)*V,t[1]=(s*F-n*z-r*N)*V,t[2]=(y*A-g*S+p*_)*V,t[3]=(u*S-h*A-f*_)*V,t[4]=(l*C-o*z-c*T)*V,t[5]=(e*z-s*C+r*T)*V,t[6]=(g*x-m*A-p*E)*V,t[7]=(d*A-u*x+f*E)*V,t[8]=(o*F-a*C+c*b)*V,t[9]=(n*C-e*F-r*b)*V,t[10]=(m*S-y*x+p*M)*V,t[11]=(h*x-d*S-f*M)*V,t[12]=(a*T-o*N-l*b)*V,t[13]=(e*N-n*T+s*b)*V,t[14]=(y*E-m*_-g*M)*V,t[15]=(d*_-h*E+u*M)*V,this}scale(t){let e=this.elements,n=t.x,s=t.y,r=t.z;return e[0]*=n,e[4]*=s,e[8]*=r,e[1]*=n,e[5]*=s,e[9]*=r,e[2]*=n,e[6]*=s,e[10]*=r,e[3]*=n,e[7]*=s,e[11]*=r,this}getMaxScaleOnAxis(){let t=this.elements,e=t[0]*t[0]+t[1]*t[1]+t[2]*t[2],n=t[4]*t[4]+t[5]*t[5]+t[6]*t[6],s=t[8]*t[8]+t[9]*t[9]+t[10]*t[10];return Math.sqrt(Math.max(e,n,s))}makeTranslation(t,e,n){return t.isVector3?this.set(1,0,0,t.x,0,1,0,t.y,0,0,1,t.z,0,0,0,1):this.set(1,0,0,t,0,1,0,e,0,0,1,n,0,0,0,1),this}makeRotationX(t){let e=Math.cos(t),n=Math.sin(t);return this.set(1,0,0,0,0,e,-n,0,0,n,e,0,0,0,0,1),this}makeRotationY(t){let e=Math.cos(t),n=Math.sin(t);return this.set(e,0,n,0,0,1,0,0,-n,0,e,0,0,0,0,1),this}makeRotationZ(t){let e=Math.cos(t),n=Math.sin(t);return this.set(e,-n,0,0,n,e,0,0,0,0,1,0,0,0,0,1),this}makeRotationAxis(t,e){let n=Math.cos(e),s=Math.sin(e),r=1-n,o=t.x,a=t.y,l=t.z,c=r*o,d=r*a;return this.set(c*o+n,c*a-s*l,c*l+s*a,0,c*a+s*l,d*a+n,d*l-s*o,0,c*l-s*a,d*l+s*o,r*l*l+n,0,0,0,0,1),this}makeScale(t,e,n){return this.set(t,0,0,0,0,e,0,0,0,0,n,0,0,0,0,1),this}makeShear(t,e,n,s,r,o){return this.set(1,n,r,0,t,1,o,0,e,s,1,0,0,0,0,1),this}compose(t,e,n){let s=this.elements,r=e._x,o=e._y,a=e._z,l=e._w,c=r+r,d=o+o,h=a+a,u=r*c,f=r*d,m=r*h,y=o*d,g=o*h,p=a*h,M=l*c,E=l*d,x=l*h,_=n.x,S=n.y,A=n.z;return s[0]=(1-(y+p))*_,s[1]=(f+x)*_,s[2]=(m-E)*_,s[3]=0,s[4]=(f-x)*S,s[5]=(1-(u+p))*S,s[6]=(g+M)*S,s[7]=0,s[8]=(m+E)*A,s[9]=(g-M)*A,s[10]=(1-(u+y))*A,s[11]=0,s[12]=t.x,s[13]=t.y,s[14]=t.z,s[15]=1,this}decompose(t,e,n){let s=this.elements;t.x=s[12],t.y=s[13],t.z=s[14];let r=this.determinantAffine();if(r===0)return n.set(1,1,1),e.identity(),this;let o=Zi.set(s[0],s[1],s[2]).length(),a=Zi.set(s[4],s[5],s[6]).length(),l=Zi.set(s[8],s[9],s[10]).length();r<0&&(o=-o),gn.copy(this);let c=1/o,d=1/a,h=1/l;return gn.elements[0]*=c,gn.elements[1]*=c,gn.elements[2]*=c,gn.elements[4]*=d,gn.elements[5]*=d,gn.elements[6]*=d,gn.elements[8]*=h,gn.elements[9]*=h,gn.elements[10]*=h,e.setFromRotationMatrix(gn),n.x=o,n.y=a,n.z=l,this}makePerspective(t,e,n,s,r,o,a=vn,l=!1){let c=this.elements,d=2*r/(e-t),h=2*r/(n-s),u=(e+t)/(e-t),f=(n+s)/(n-s),m,y;if(l)m=r/(o-r),y=o*r/(o-r);else if(a===vn)m=-(o+r)/(o-r),y=-2*o*r/(o-r);else if(a===xs)m=-o/(o-r),y=-o*r/(o-r);else throw new Error("THREE.Matrix4.makePerspective(): Invalid coordinate system: "+a);return c[0]=d,c[4]=0,c[8]=u,c[12]=0,c[1]=0,c[5]=h,c[9]=f,c[13]=0,c[2]=0,c[6]=0,c[10]=m,c[14]=y,c[3]=0,c[7]=0,c[11]=-1,c[15]=0,this}makeOrthographic(t,e,n,s,r,o,a=vn,l=!1){let c=this.elements,d=2/(e-t),h=2/(n-s),u=-(e+t)/(e-t),f=-(n+s)/(n-s),m,y;if(l)m=1/(o-r),y=o/(o-r);else if(a===vn)m=-2/(o-r),y=-(o+r)/(o-r);else if(a===xs)m=-1/(o-r),y=-r/(o-r);else throw new Error("THREE.Matrix4.makeOrthographic(): Invalid coordinate system: "+a);return c[0]=d,c[4]=0,c[8]=0,c[12]=u,c[1]=0,c[5]=h,c[9]=0,c[13]=f,c[2]=0,c[6]=0,c[10]=m,c[14]=y,c[3]=0,c[7]=0,c[11]=0,c[15]=1,this}equals(t){let e=this.elements,n=t.elements;for(let s=0;s<16;s++)if(e[s]!==n[s])return!1;return!0}fromArray(t,e=0){for(let n=0;n<16;n++)this.elements[n]=t[n+e];return this}toArray(t=[],e=0){let n=this.elements;return t[e]=n[0],t[e+1]=n[1],t[e+2]=n[2],t[e+3]=n[3],t[e+4]=n[4],t[e+5]=n[5],t[e+6]=n[6],t[e+7]=n[7],t[e+8]=n[8],t[e+9]=n[9],t[e+10]=n[10],t[e+11]=n[11],t[e+12]=n[12],t[e+13]=n[13],t[e+14]=n[14],t[e+15]=n[15],t}},Zi=new I,gn=new re,ff=new I(0,0,0),pf=new I(1,1,1),ci=new I,po=new I,sn=new I,Y0=new re,$0=new Nn,Fn=class i{constructor(t=0,e=0,n=0,s=i.DEFAULT_ORDER){this.isEuler=!0,this._x=t,this._y=e,this._z=n,this._order=s}get x(){return this._x}set x(t){this._x=t,this._onChangeCallback()}get y(){return this._y}set y(t){this._y=t,this._onChangeCallback()}get z(){return this._z}set z(t){this._z=t,this._onChangeCallback()}get order(){return this._order}set order(t){this._order=t,this._onChangeCallback()}set(t,e,n,s=this._order){return this._x=t,this._y=e,this._z=n,this._order=s,this._onChangeCallback(),this}clone(){return new this.constructor(this._x,this._y,this._z,this._order)}copy(t){return this._x=t._x,this._y=t._y,this._z=t._z,this._order=t._order,this._onChangeCallback(),this}setFromRotationMatrix(t,e=this._order,n=!0){let s=t.elements,r=s[0],o=s[4],a=s[8],l=s[1],c=s[5],d=s[9],h=s[2],u=s[6],f=s[10];switch(e){case"XYZ":this._y=Math.asin(Jt(a,-1,1)),Math.abs(a)<.9999999?(this._x=Math.atan2(-d,f),this._z=Math.atan2(-o,r)):(this._x=Math.atan2(u,c),this._z=0);break;case"YXZ":this._x=Math.asin(-Jt(d,-1,1)),Math.abs(d)<.9999999?(this._y=Math.atan2(a,f),this._z=Math.atan2(l,c)):(this._y=Math.atan2(-h,r),this._z=0);break;case"ZXY":this._x=Math.asin(Jt(u,-1,1)),Math.abs(u)<.9999999?(this._y=Math.atan2(-h,f),this._z=Math.atan2(-o,c)):(this._y=0,this._z=Math.atan2(l,r));break;case"ZYX":this._y=Math.asin(-Jt(h,-1,1)),Math.abs(h)<.9999999?(this._x=Math.atan2(u,f),this._z=Math.atan2(l,r)):(this._x=0,this._z=Math.atan2(-o,c));break;case"YZX":this._z=Math.asin(Jt(l,-1,1)),Math.abs(l)<.9999999?(this._x=Math.atan2(-d,c),this._y=Math.atan2(-h,r)):(this._x=0,this._y=Math.atan2(a,f));break;case"XZY":this._z=Math.asin(-Jt(o,-1,1)),Math.abs(o)<.9999999?(this._x=Math.atan2(u,c),this._y=Math.atan2(a,r)):(this._x=Math.atan2(-d,f),this._y=0);break;default:Yt("Euler: .setFromRotationMatrix() encountered an unknown order: "+e)}return this._order=e,n===!0&&this._onChangeCallback(),this}setFromQuaternion(t,e,n){return Y0.makeRotationFromQuaternion(t),this.setFromRotationMatrix(Y0,e,n)}setFromVector3(t,e=this._order){return this.set(t.x,t.y,t.z,e)}reorder(t){return $0.setFromEuler(this),this.setFromQuaternion($0,t)}equals(t){return t._x===this._x&&t._y===this._y&&t._z===this._z&&t._order===this._order}fromArray(t){return this._x=t[0],this._y=t[1],this._z=t[2],t[3]!==void 0&&(this._order=t[3]),this._onChangeCallback(),this}toArray(t=[],e=0){return t[e]=this._x,t[e+1]=this._y,t[e+2]=this._z,t[e+3]=this._order,t}_onChange(t){return this._onChangeCallback=t,this}_onChangeCallback(){}*[Symbol.iterator](){yield this._x,yield this._y,yield this._z,yield this._order}};Fn.DEFAULT_ORDER="XYZ";var gr=class{constructor(){this.mask=1}set(t){this.mask=(1<<t|0)>>>0}enable(t){this.mask|=1<<t|0}enableAll(){this.mask=-1}toggle(t){this.mask^=1<<t|0}disable(t){this.mask&=~(1<<t|0)}disableAll(){this.mask=0}test(t){return(this.mask&t.mask)!==0}isEnabled(t){return(this.mask&(1<<t|0))!==0}},mf=0,Z0=new I,Ji=new Nn,Jn=new re,mo=new I,tr=new I,gf=new I,xf=new Nn,J0=new I(1,0,0),K0=new I(0,1,0),j0=new I(0,0,1),Q0={type:"added"},yf={type:"removed"},Ki={type:"childadded",child:null},Gl={type:"childremoved",child:null},Ue=class i extends Un{constructor(){super(),this.isObject3D=!0,Object.defineProperty(this,"id",{value:mf++}),this.uuid=Ln(),this.name="",this.type="Object3D",this.parent=null,this.children=[],this.up=i.DEFAULT_UP.clone();let t=new I,e=new Fn,n=new Nn,s=new I(1,1,1);function r(){n.setFromEuler(e,!1)}function o(){e.setFromQuaternion(n,void 0,!1)}e._onChange(r),n._onChange(o),Object.defineProperties(this,{position:{configurable:!0,enumerable:!0,value:t},rotation:{configurable:!0,enumerable:!0,value:e},quaternion:{configurable:!0,enumerable:!0,value:n},scale:{configurable:!0,enumerable:!0,value:s},modelViewMatrix:{value:new re},normalMatrix:{value:new Kt}}),this.matrix=new re,this.matrixWorld=new re,this.matrixAutoUpdate=i.DEFAULT_MATRIX_AUTO_UPDATE,this.matrixWorldAutoUpdate=i.DEFAULT_MATRIX_WORLD_AUTO_UPDATE,this.matrixWorldNeedsUpdate=!1,this.layers=new gr,this.visible=!0,this.castShadow=!1,this.receiveShadow=!1,this.frustumCulled=!0,this.renderOrder=0,this.animations=[],this.customDepthMaterial=void 0,this.customDistanceMaterial=void 0,this.static=!1,this.userData={},this.pivot=null}onBeforeShadow(){}onAfterShadow(){}onBeforeRender(){}onAfterRender(){}applyMatrix4(t){this.matrixAutoUpdate&&this.updateMatrix(),this.matrix.premultiply(t),this.matrix.decompose(this.position,this.quaternion,this.scale)}applyQuaternion(t){return this.quaternion.premultiply(t),this}setRotationFromAxisAngle(t,e){this.quaternion.setFromAxisAngle(t,e)}setRotationFromEuler(t){this.quaternion.setFromEuler(t,!0)}setRotationFromMatrix(t){this.quaternion.setFromRotationMatrix(t)}setRotationFromQuaternion(t){this.quaternion.copy(t)}rotateOnAxis(t,e){return Ji.setFromAxisAngle(t,e),this.quaternion.multiply(Ji),this}rotateOnWorldAxis(t,e){return Ji.setFromAxisAngle(t,e),this.quaternion.premultiply(Ji),this}rotateX(t){return this.rotateOnAxis(J0,t)}rotateY(t){return this.rotateOnAxis(K0,t)}rotateZ(t){return this.rotateOnAxis(j0,t)}translateOnAxis(t,e){return Z0.copy(t).applyQuaternion(this.quaternion),this.position.add(Z0.multiplyScalar(e)),this}translateX(t){return this.translateOnAxis(J0,t)}translateY(t){return this.translateOnAxis(K0,t)}translateZ(t){return this.translateOnAxis(j0,t)}localToWorld(t){return this.updateWorldMatrix(!0,!1),t.applyMatrix4(this.matrixWorld)}worldToLocal(t){return this.updateWorldMatrix(!0,!1),t.applyMatrix4(Jn.copy(this.matrixWorld).invert())}lookAt(t,e,n){t.isVector3?mo.copy(t):mo.set(t,e,n);let s=this.parent;this.updateWorldMatrix(!0,!1),tr.setFromMatrixPosition(this.matrixWorld),this.isCamera||this.isLight?Jn.lookAt(tr,mo,this.up):Jn.lookAt(mo,tr,this.up),this.quaternion.setFromRotationMatrix(Jn),s&&(Jn.extractRotation(s.matrixWorld),Ji.setFromRotationMatrix(Jn),this.quaternion.premultiply(Ji.invert()))}add(t){if(arguments.length>1){for(let e=0;e<arguments.length;e++)this.add(arguments[e]);return this}return t===this?($t("Object3D.add: object can't be added as a child of itself.",t),this):(t&&t.isObject3D?(t.removeFromParent(),t.parent=this,this.children.push(t),t.dispatchEvent(Q0),Ki.child=t,this.dispatchEvent(Ki),Ki.child=null):$t("Object3D.add: object not an instance of THREE.Object3D.",t),this)}remove(t){if(arguments.length>1){for(let n=0;n<arguments.length;n++)this.remove(arguments[n]);return this}let e=this.children.indexOf(t);return e!==-1&&(t.parent=null,this.children.splice(e,1),t.dispatchEvent(yf),Gl.child=t,this.dispatchEvent(Gl),Gl.child=null),this}removeFromParent(){let t=this.parent;return t!==null&&t.remove(this),this}clear(){return this.remove(...this.children)}attach(t){return this.updateWorldMatrix(!0,!1),Jn.copy(this.matrixWorld).invert(),t.parent!==null&&(t.parent.updateWorldMatrix(!0,!1),Jn.multiply(t.parent.matrixWorld)),t.applyMatrix4(Jn),t.removeFromParent(),t.parent=this,this.children.push(t),t.updateWorldMatrix(!1,!0),t.dispatchEvent(Q0),Ki.child=t,this.dispatchEvent(Ki),Ki.child=null,this}getObjectById(t){return this.getObjectByProperty("id",t)}getObjectByName(t){return this.getObjectByProperty("name",t)}getObjectByProperty(t,e){if(this[t]===e)return this;for(let n=0,s=this.children.length;n<s;n++){let o=this.children[n].getObjectByProperty(t,e);if(o!==void 0)return o}}getObjectsByProperty(t,e,n=[]){this[t]===e&&n.push(this);let s=this.children;for(let r=0,o=s.length;r<o;r++)s[r].getObjectsByProperty(t,e,n);return n}getWorldPosition(t){return this.updateWorldMatrix(!0,!1),t.setFromMatrixPosition(this.matrixWorld)}getWorldQuaternion(t){return this.updateWorldMatrix(!0,!1),this.matrixWorld.decompose(tr,t,gf),t}getWorldScale(t){return this.updateWorldMatrix(!0,!1),this.matrixWorld.decompose(tr,xf,t),t}getWorldDirection(t){this.updateWorldMatrix(!0,!1);let e=this.matrixWorld.elements;return t.set(e[8],e[9],e[10]).normalize()}raycast(){}intersectsFrustum(){}traverse(t){t(this);let e=this.children;for(let n=0,s=e.length;n<s;n++)e[n].traverse(t)}traverseVisible(t){if(this.visible===!1)return;t(this);let e=this.children;for(let n=0,s=e.length;n<s;n++)e[n].traverseVisible(t)}traverseAncestors(t){let e=this.parent;e!==null&&(t(e),e.traverseAncestors(t))}updateMatrix(){this.matrix.compose(this.position,this.quaternion,this.scale);let t=this.pivot;if(t!==null){let e=t.x,n=t.y,s=t.z,r=this.matrix.elements;r[12]+=e-r[0]*e-r[4]*n-r[8]*s,r[13]+=n-r[1]*e-r[5]*n-r[9]*s,r[14]+=s-r[2]*e-r[6]*n-r[10]*s}this.matrixWorldNeedsUpdate=!0}updateMatrixWorld(t){this.matrixAutoUpdate&&this.updateMatrix(),(this.matrixWorldNeedsUpdate||t)&&(this.matrixWorldAutoUpdate===!0&&(this.parent===null?this.matrixWorld.copy(this.matrix):this.matrixWorld.multiplyMatrices(this.parent.matrixWorld,this.matrix)),this.matrixWorldNeedsUpdate=!1,t=!0);let e=this.children;for(let n=0,s=e.length;n<s;n++)e[n].updateMatrixWorld(t)}updateWorldMatrix(t,e,n=!1){let s=this.parent;if(t===!0&&s!==null&&s.updateWorldMatrix(!0,!1),this.matrixAutoUpdate&&this.updateMatrix(),(this.matrixWorldNeedsUpdate||n)&&(this.matrixWorldAutoUpdate===!0&&(this.parent===null?this.matrixWorld.copy(this.matrix):this.matrixWorld.multiplyMatrices(this.parent.matrixWorld,this.matrix)),this.matrixWorldNeedsUpdate=!1,n=!0),e===!0){let r=this.children;for(let o=0,a=r.length;o<a;o++)r[o].updateWorldMatrix(!1,!0,n)}}toJSON(t){let e=t===void 0||typeof t=="string",n={};e&&(t={geometries:{},materials:{},textures:{},images:{},shapes:{},skeletons:{},animations:{},nodes:{}},n.metadata={version:4.7,type:"Object",generator:"Object3D.toJSON"});let s={};s.uuid=this.uuid,s.type=this.type,s.name=this.name,s.castShadow=this.castShadow,s.receiveShadow=this.receiveShadow,s.visible=this.visible,s.frustumCulled=this.frustumCulled,s.renderOrder=this.renderOrder,s.static=this.static,s.matrixAutoUpdate=this.matrixAutoUpdate,Object.keys(this.userData).length>0&&(s.userData=this.userData),s.layers=this.layers.mask,s.matrix=this.matrix.toArray(),s.up=this.up.toArray(),this.pivot!==null&&(s.pivot=this.pivot.toArray()),this.morphTargetDictionary!==void 0&&(s.morphTargetDictionary=Object.assign({},this.morphTargetDictionary)),this.morphTargetInfluences!==void 0&&(s.morphTargetInfluences=this.morphTargetInfluences.slice()),this.isInstancedMesh&&(s.type="InstancedMesh",s.count=this.count,s.instanceMatrix=this.instanceMatrix.toJSON(),this.instanceColor!==null&&(s.instanceColor=this.instanceColor.toJSON())),this.isBatchedMesh&&(s.type="BatchedMesh",s.perObjectFrustumCulled=this.perObjectFrustumCulled,s.sortObjects=this.sortObjects,s.drawRanges=this._drawRanges,s.reservedRanges=this._reservedRanges,s.geometryInfo=this._geometryInfo.map(a=>({...a,boundingBox:a.boundingBox?a.boundingBox.toJSON():void 0,boundingSphere:a.boundingSphere?a.boundingSphere.toJSON():void 0})),s.instanceInfo=this._instanceInfo.map(a=>({...a})),s.availableInstanceIds=this._availableInstanceIds.slice(),s.availableGeometryIds=this._availableGeometryIds.slice(),s.nextIndexStart=this._nextIndexStart,s.nextVertexStart=this._nextVertexStart,s.geometryCount=this._geometryCount,s.maxInstanceCount=this._maxInstanceCount,s.maxVertexCount=this._maxVertexCount,s.maxIndexCount=this._maxIndexCount,s.geometryInitialized=this._geometryInitialized,s.matricesTexture=this._matricesTexture.toJSON(t),s.indirectTexture=this._indirectTexture.toJSON(t),this._colorsTexture!==null&&(s.colorsTexture=this._colorsTexture.toJSON(t)),this.boundingSphere!==null&&(s.boundingSphere=this.boundingSphere.toJSON()),this.boundingBox!==null&&(s.boundingBox=this.boundingBox.toJSON()));function r(a,l){return a[l.uuid]===void 0&&(a[l.uuid]=l.toJSON(t)),l.uuid}if(this.isScene)this.background&&(this.background.isColor?s.background=this.background.toJSON():this.background.isTexture&&(s.background=this.background.toJSON(t).uuid)),this.environment&&this.environment.isTexture&&this.environment.isRenderTargetTexture!==!0&&(s.environment=this.environment.toJSON(t).uuid);else if(this.isMesh||this.isLine||this.isPoints){s.geometry=r(t.geometries,this.geometry);let a=this.geometry.parameters;if(a!==void 0&&a.shapes!==void 0){let l=a.shapes;if(Array.isArray(l))for(let c=0,d=l.length;c<d;c++){let h=l[c];r(t.shapes,h)}else r(t.shapes,l)}}if(this.isSkinnedMesh&&(s.bindMode=this.bindMode,s.bindMatrix=this.bindMatrix.toArray(),this.skeleton!==void 0&&(r(t.skeletons,this.skeleton),s.skeleton=this.skeleton.uuid)),this.material!==void 0)if(Array.isArray(this.material)){let a=[];for(let l=0,c=this.material.length;l<c;l++)a.push(r(t.materials,this.material[l]));s.material=a}else s.material=r(t.materials,this.material);if(this.children.length>0){s.children=[];for(let a=0;a<this.children.length;a++)s.children.push(this.children[a].toJSON(t).object)}if(this.animations.length>0){s.animations=[];for(let a=0;a<this.animations.length;a++){let l=this.animations[a];s.animations.push(r(t.animations,l))}}if(e){let a=o(t.geometries),l=o(t.materials),c=o(t.textures),d=o(t.images),h=o(t.shapes),u=o(t.skeletons),f=o(t.animations),m=o(t.nodes);a.length>0&&(n.geometries=a),l.length>0&&(n.materials=l),c.length>0&&(n.textures=c),d.length>0&&(n.images=d),h.length>0&&(n.shapes=h),u.length>0&&(n.skeletons=u),f.length>0&&(n.animations=f),m.length>0&&(n.nodes=m)}return n.object=s,n;function o(a){let l=[];for(let c in a){let d=a[c];delete d.metadata,l.push(d)}return l}}clone(t){return new this.constructor().copy(this,t)}copy(t,e=!0){if(this.name=t.name,this.up.copy(t.up),this.position.copy(t.position),this.rotation.order=t.rotation.order,this.quaternion.copy(t.quaternion),this.scale.copy(t.scale),this.pivot=t.pivot!==null?t.pivot.clone():null,this.matrix.copy(t.matrix),this.matrixWorld.copy(t.matrixWorld),this.matrixAutoUpdate=t.matrixAutoUpdate,this.matrixWorldAutoUpdate=t.matrixWorldAutoUpdate,this.matrixWorldNeedsUpdate=t.matrixWorldNeedsUpdate,this.layers.mask=t.layers.mask,this.visible=t.visible,this.castShadow=t.castShadow,this.receiveShadow=t.receiveShadow,this.frustumCulled=t.frustumCulled,this.renderOrder=t.renderOrder,this.static=t.static,this.animations=t.animations.slice(),this.userData=JSON.parse(JSON.stringify(t.userData)),e===!0)for(let n=0;n<t.children.length;n++){let s=t.children[n];this.add(s.clone())}return this}dispose(){this.dispatchEvent({type:"dispose"})}};Ue.DEFAULT_UP=new I(0,1,0);Ue.DEFAULT_MATRIX_AUTO_UPDATE=!0;Ue.DEFAULT_MATRIX_WORLD_AUTO_UPDATE=!0;var Ce=class extends Ue{constructor(){super(),this.isGroup=!0,this.type="Group"}},_f={type:"move"},Ms=class{constructor(){this._targetRay=null,this._grip=null,this._hand=null}getHandSpace(){return this._hand===null&&(this._hand=new Ce,this._hand.matrixAutoUpdate=!1,this._hand.visible=!1,this._hand.joints={},this._hand.inputState={pinching:!1}),this._hand}getTargetRaySpace(){return this._targetRay===null&&(this._targetRay=new Ce,this._targetRay.matrixAutoUpdate=!1,this._targetRay.visible=!1,this._targetRay.hasLinearVelocity=!1,this._targetRay.linearVelocity=new I,this._targetRay.hasAngularVelocity=!1,this._targetRay.angularVelocity=new I),this._targetRay}getGripSpace(){return this._grip===null&&(this._grip=new Ce,this._grip.matrixAutoUpdate=!1,this._grip.visible=!1,this._grip.hasLinearVelocity=!1,this._grip.linearVelocity=new I,this._grip.hasAngularVelocity=!1,this._grip.angularVelocity=new I,this._grip.eventsEnabled=!1),this._grip}dispatchEvent(t){return this._targetRay!==null&&this._targetRay.dispatchEvent(t),this._grip!==null&&this._grip.dispatchEvent(t),this._hand!==null&&this._hand.dispatchEvent(t),this}connect(t){if(t&&t.hand){let e=this._hand;if(e)for(let n of t.hand.values())this._getHandJoint(e,n)}return this.dispatchEvent({type:"connected",data:t}),this}disconnect(t){return this.dispatchEvent({type:"disconnected",data:t}),this._targetRay!==null&&(this._targetRay.visible=!1),this._grip!==null&&(this._grip.visible=!1),this._hand!==null&&(this._hand.visible=!1),this}update(t,e,n){let s=null,r=null,o=null,a=this._targetRay,l=this._grip,c=this._hand;if(t&&e.session.visibilityState!=="visible-blurred"){if(c&&t.hand){o=!0;for(let y of t.hand.values()){let g=e.getJointPose(y,n),p=this._getHandJoint(c,y);g!==null&&(p.matrix.fromArray(g.transform.matrix),p.matrix.decompose(p.position,p.rotation,p.scale),p.matrixWorldNeedsUpdate=!0,p.jointRadius=g.radius),p.visible=g!==null}let d=c.joints["index-finger-tip"],h=c.joints["thumb-tip"],u=d.position.distanceTo(h.position),f=.02,m=.005;c.inputState.pinching&&u>f+m?(c.inputState.pinching=!1,this.dispatchEvent({type:"pinchend",handedness:t.handedness,target:this})):!c.inputState.pinching&&u<=f-m&&(c.inputState.pinching=!0,this.dispatchEvent({type:"pinchstart",handedness:t.handedness,target:this}))}else l!==null&&t.gripSpace&&(r=e.getPose(t.gripSpace,n),r!==null&&(l.matrix.fromArray(r.transform.matrix),l.matrix.decompose(l.position,l.rotation,l.scale),l.matrixWorldNeedsUpdate=!0,r.linearVelocity?(l.hasLinearVelocity=!0,l.linearVelocity.copy(r.linearVelocity)):l.hasLinearVelocity=!1,r.angularVelocity?(l.hasAngularVelocity=!0,l.angularVelocity.copy(r.angularVelocity)):l.hasAngularVelocity=!1,l.eventsEnabled&&l.dispatchEvent({type:"gripUpdated",data:t,target:this})));a!==null&&(s=e.getPose(t.targetRaySpace,n),s===null&&r!==null&&(s=r),s!==null&&(a.matrix.fromArray(s.transform.matrix),a.matrix.decompose(a.position,a.rotation,a.scale),a.matrixWorldNeedsUpdate=!0,s.linearVelocity?(a.hasLinearVelocity=!0,a.linearVelocity.copy(s.linearVelocity)):a.hasLinearVelocity=!1,s.angularVelocity?(a.hasAngularVelocity=!0,a.angularVelocity.copy(s.angularVelocity)):a.hasAngularVelocity=!1,this.dispatchEvent(_f)))}return a!==null&&(a.visible=s!==null),l!==null&&(l.visible=r!==null),c!==null&&(c.visible=o!==null),this}_getHandJoint(t,e){if(t.joints[e.jointName]===void 0){let n=new Ce;n.matrixAutoUpdate=!1,n.visible=!1,t.joints[e.jointName]=n,t.add(n)}return t.joints[e.jointName]}},nh={aliceblue:15792383,antiquewhite:16444375,aqua:65535,aquamarine:8388564,azure:15794175,beige:16119260,bisque:16770244,black:0,blanchedalmond:16772045,blue:255,blueviolet:9055202,brown:10824234,burlywood:14596231,cadetblue:6266528,chartreuse:8388352,chocolate:13789470,coral:16744272,cornflowerblue:6591981,cornsilk:16775388,crimson:14423100,cyan:65535,darkblue:139,darkcyan:35723,darkgoldenrod:12092939,darkgray:11119017,darkgreen:25600,darkgrey:11119017,darkkhaki:12433259,darkmagenta:9109643,darkolivegreen:5597999,darkorange:16747520,darkorchid:10040012,darkred:9109504,darksalmon:15308410,darkseagreen:9419919,darkslateblue:4734347,darkslategray:3100495,darkslategrey:3100495,darkturquoise:52945,darkviolet:9699539,deeppink:16716947,deepskyblue:49151,dimgray:6908265,dimgrey:6908265,dodgerblue:2003199,firebrick:11674146,floralwhite:16775920,forestgreen:2263842,fuchsia:16711935,gainsboro:14474460,ghostwhite:16316671,gold:16766720,goldenrod:14329120,gray:8421504,green:32768,greenyellow:11403055,grey:8421504,honeydew:15794160,hotpink:16738740,indianred:13458524,indigo:4915330,ivory:16777200,khaki:15787660,lavender:15132410,lavenderblush:16773365,lawngreen:8190976,lemonchiffon:16775885,lightblue:11393254,lightcoral:15761536,lightcyan:14745599,lightgoldenrodyellow:16448210,lightgray:13882323,lightgreen:9498256,lightgrey:13882323,lightpink:16758465,lightsalmon:16752762,lightseagreen:2142890,lightskyblue:8900346,lightslategray:7833753,lightslategrey:7833753,lightsteelblue:11584734,lightyellow:16777184,lime:65280,limegreen:3329330,linen:16445670,magenta:16711935,maroon:8388608,mediumaquamarine:6737322,mediumblue:205,mediumorchid:12211667,mediumpurple:9662683,mediumseagreen:3978097,mediumslateblue:8087790,mediumspringgreen:64154,mediumturquoise:4772300,mediumvioletred:13047173,midnightblue:1644912,mintcream:16121850,mistyrose:16770273,moccasin:16770229,navajowhite:16768685,navy:128,oldlace:16643558,olive:8421376,olivedrab:7048739,orange:16753920,orangered:16729344,orchid:14315734,palegoldenrod:15657130,palegreen:10025880,paleturquoise:11529966,palevioletred:14381203,papayawhip:16773077,peachpuff:16767673,peru:13468991,pink:16761035,plum:14524637,powderblue:11591910,purple:8388736,rebeccapurple:6697881,red:16711680,rosybrown:12357519,royalblue:4286945,saddlebrown:9127187,salmon:16416882,sandybrown:16032864,seagreen:3050327,seashell:16774638,sienna:10506797,silver:12632256,skyblue:8900331,slateblue:6970061,slategray:7372944,slategrey:7372944,snow:16775930,springgreen:65407,steelblue:4620980,tan:13808780,teal:32896,thistle:14204888,tomato:16737095,turquoise:4251856,violet:15631086,wheat:16113331,white:16777215,whitesmoke:16119285,yellow:16776960,yellowgreen:10145074},ui={h:0,s:0,l:0},go={h:0,s:0,l:0};function Wl(i,t,e){return e<0&&(e+=1),e>1&&(e-=1),e<1/6?i+(t-i)*6*e:e<1/2?t:e<2/3?i+(t-i)*6*(2/3-e):i}var Xt=class{constructor(t,e,n){return this.isColor=!0,this.r=1,this.g=1,this.b=1,this.set(t,e,n)}set(t,e,n){if(e===void 0&&n===void 0){let s=t;s&&s.isColor?this.copy(s):typeof s=="number"?this.setHex(s):typeof s=="string"&&this.setStyle(s)}else this.setRGB(t,e,n);return this}setScalar(t){return this.r=t,this.g=t,this.b=t,this}setHex(t,e=we){return t=Math.floor(t),this.r=(t>>16&255)/255,this.g=(t>>8&255)/255,this.b=(t&255)/255,ie.colorSpaceToWorking(this,e),this}setRGB(t,e,n,s=ie.workingColorSpace){return this.r=t,this.g=e,this.b=n,ie.colorSpaceToWorking(this,s),this}setHSL(t,e,n,s=ie.workingColorSpace){if(t=Wc(t,1),e=Jt(e,0,1),n=Jt(n,0,1),e===0)this.r=this.g=this.b=n;else{let r=n<=.5?n*(1+e):n+e-n*e,o=2*n-r;this.r=Wl(o,r,t+1/3),this.g=Wl(o,r,t),this.b=Wl(o,r,t-1/3)}return ie.colorSpaceToWorking(this,s),this}setStyle(t,e=we){function n(r){r!==void 0&&parseFloat(r)<1&&Yt("Color: Alpha component of "+t+" will be ignored.")}let s;if(s=/^(\w+)\(([^\)]*)\)/.exec(t)){let r,o=s[1],a=s[2];switch(o){case"rgb":case"rgba":if(r=/^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*(\d*\.?\d+)\s*)?$/.exec(a))return n(r[4]),this.setRGB(Math.min(255,parseInt(r[1],10))/255,Math.min(255,parseInt(r[2],10))/255,Math.min(255,parseInt(r[3],10))/255,e);if(r=/^\s*(\d+)\%\s*,\s*(\d+)\%\s*,\s*(\d+)\%\s*(?:,\s*(\d*\.?\d+)\s*)?$/.exec(a))return n(r[4]),this.setRGB(Math.min(100,parseInt(r[1],10))/100,Math.min(100,parseInt(r[2],10))/100,Math.min(100,parseInt(r[3],10))/100,e);break;case"hsl":case"hsla":if(r=/^\s*(\d*\.?\d+)\s*,\s*(\d*\.?\d+)\%\s*,\s*(\d*\.?\d+)\%\s*(?:,\s*(\d*\.?\d+)\s*)?$/.exec(a))return n(r[4]),this.setHSL(parseFloat(r[1])/360,parseFloat(r[2])/100,parseFloat(r[3])/100,e);break;default:Yt("Color: Unknown color model "+t)}}else if(s=/^\#([A-Fa-f\d]+)$/.exec(t)){let r=s[1],o=r.length;if(o===3)return this.setRGB(parseInt(r.charAt(0),16)/15,parseInt(r.charAt(1),16)/15,parseInt(r.charAt(2),16)/15,e);if(o===6)return this.setHex(parseInt(r,16),e);Yt("Color: Invalid hex color "+t)}else if(t&&t.length>0)return this.setColorName(t,e);return this}setColorName(t,e=we){let n=nh[t.toLowerCase()];return n!==void 0?this.setHex(n,e):Yt("Color: Unknown color "+t),this}clone(){return new this.constructor(this.r,this.g,this.b)}copy(t){return this.r=t.r,this.g=t.g,this.b=t.b,this}copySRGBToLinear(t){return this.r=ei(t.r),this.g=ei(t.g),this.b=ei(t.b),this}copyLinearToSRGB(t){return this.r=ms(t.r),this.g=ms(t.g),this.b=ms(t.b),this}convertSRGBToLinear(){return this.copySRGBToLinear(this),this}convertLinearToSRGB(){return this.copyLinearToSRGB(this),this}getHex(t=we){return ie.workingToColorSpace(Ge.copy(this),t),Math.round(Jt(Ge.r*255,0,255))*65536+Math.round(Jt(Ge.g*255,0,255))*256+Math.round(Jt(Ge.b*255,0,255))}getHexString(t=we){return("000000"+this.getHex(t).toString(16)).slice(-6)}getHSL(t,e=ie.workingColorSpace){ie.workingToColorSpace(Ge.copy(this),e);let n=Ge.r,s=Ge.g,r=Ge.b,o=Math.max(n,s,r),a=Math.min(n,s,r),l,c,d=(a+o)/2;if(a===o)l=0,c=0;else{let h=o-a;switch(c=d<=.5?h/(o+a):h/(2-o-a),o){case n:l=(s-r)/h+(s<r?6:0);break;case s:l=(r-n)/h+2;break;case r:l=(n-s)/h+4;break}l/=6}return t.h=l,t.s=c,t.l=d,t}getRGB(t,e=ie.workingColorSpace){return ie.workingToColorSpace(Ge.copy(this),e),t.r=Ge.r,t.g=Ge.g,t.b=Ge.b,t}getStyle(t=we){ie.workingToColorSpace(Ge.copy(this),t);let e=Ge.r,n=Ge.g,s=Ge.b;return t!==we?`color(${t} ${e.toFixed(3)} ${n.toFixed(3)} ${s.toFixed(3)})`:`rgb(${Math.round(e*255)},${Math.round(n*255)},${Math.round(s*255)})`}offsetHSL(t,e,n){return this.getHSL(ui),this.setHSL(ui.h+t,ui.s+e,ui.l+n)}add(t){return this.r+=t.r,this.g+=t.g,this.b+=t.b,this}addColors(t,e){return this.r=t.r+e.r,this.g=t.g+e.g,this.b=t.b+e.b,this}addScalar(t){return this.r+=t,this.g+=t,this.b+=t,this}sub(t){return this.r=Math.max(0,this.r-t.r),this.g=Math.max(0,this.g-t.g),this.b=Math.max(0,this.b-t.b),this}multiply(t){return this.r*=t.r,this.g*=t.g,this.b*=t.b,this}multiplyScalar(t){return this.r*=t,this.g*=t,this.b*=t,this}lerp(t,e){return this.r+=(t.r-this.r)*e,this.g+=(t.g-this.g)*e,this.b+=(t.b-this.b)*e,this}lerpColors(t,e,n){return this.r=t.r+(e.r-t.r)*n,this.g=t.g+(e.g-t.g)*n,this.b=t.b+(e.b-t.b)*n,this}lerpHSL(t,e){this.getHSL(ui),t.getHSL(go);let n=lr(ui.h,go.h,e),s=lr(ui.s,go.s,e),r=lr(ui.l,go.l,e);return this.setHSL(n,s,r),this}setFromVector3(t){return this.r=t.x,this.g=t.y,this.b=t.z,this}applyMatrix3(t){let e=this.r,n=this.g,s=this.b,r=t.elements;return this.r=r[0]*e+r[3]*n+r[6]*s,this.g=r[1]*e+r[4]*n+r[7]*s,this.b=r[2]*e+r[5]*n+r[8]*s,this}equals(t){return t.r===this.r&&t.g===this.g&&t.b===this.b}fromArray(t,e=0){return this.r=t[e],this.g=t[e+1],this.b=t[e+2],this}toArray(t=[],e=0){return t[e]=this.r,t[e+1]=this.g,t[e+2]=this.b,t}fromBufferAttribute(t,e){return this.r=t.getX(e),this.g=t.getY(e),this.b=t.getZ(e),this}toJSON(){return this.getHex()}*[Symbol.iterator](){yield this.r,yield this.g,yield this.b}},Ge=new Xt;Xt.NAMES=nh;var Ni=class extends Ue{constructor(){super(),this.isScene=!0,this.type="Scene",this.background=null,this.environment=null,this.fog=null,this.backgroundBlurriness=0,this.backgroundIntensity=1,this.backgroundRotation=new Fn,this.environmentIntensity=1,this.environmentRotation=new Fn,this.overrideMaterial=null,typeof __THREE_DEVTOOLS__<"u"&&__THREE_DEVTOOLS__.dispatchEvent(new CustomEvent("observe",{detail:this}))}copy(t,e){return super.copy(t,e),t.background!==null&&(this.background=t.background.clone()),t.environment!==null&&(this.environment=t.environment.clone()),t.fog!==null&&(this.fog=t.fog.clone()),this.backgroundBlurriness=t.backgroundBlurriness,this.backgroundIntensity=t.backgroundIntensity,this.backgroundRotation.copy(t.backgroundRotation),this.environmentIntensity=t.environmentIntensity,this.environmentRotation.copy(t.environmentRotation),t.overrideMaterial!==null&&(this.overrideMaterial=t.overrideMaterial.clone()),this.matrixAutoUpdate=t.matrixAutoUpdate,this}toJSON(t){let e=super.toJSON(t);return this.fog!==null&&(e.object.fog=this.fog.toJSON()),e.object.backgroundBlurriness=this.backgroundBlurriness,e.object.backgroundIntensity=this.backgroundIntensity,e.object.backgroundRotation=this.backgroundRotation.toArray(),e.object.environmentIntensity=this.environmentIntensity,e.object.environmentRotation=this.environmentRotation.toArray(),e}},xn=new I,Kn=new I,Xl=new I,jn=new I,ji=new I,Qi=new I,tu=new I,ql=new I,Yl=new I,$l=new I,Zl=new oe,Jl=new oe,Kl=new oe,hn=class i{constructor(t=new I,e=new I,n=new I){this.a=t,this.b=e,this.c=n}static getNormal(t,e,n,s){s.subVectors(n,e),xn.subVectors(t,e),s.cross(xn);let r=s.lengthSq();return r>0?s.multiplyScalar(1/Math.sqrt(r)):s.set(0,0,0)}static getBarycoord(t,e,n,s,r){xn.subVectors(s,e),Kn.subVectors(n,e),Xl.subVectors(t,e);let o=xn.dot(xn),a=xn.dot(Kn),l=xn.dot(Xl),c=Kn.dot(Kn),d=Kn.dot(Xl),h=o*c-a*a;if(h===0)return r.set(0,0,0),null;let u=1/h,f=(c*l-a*d)*u,m=(o*d-a*l)*u;return r.set(1-f-m,m,f)}static containsPoint(t,e,n,s){return this.getBarycoord(t,e,n,s,jn)===null?!1:jn.x>=0&&jn.y>=0&&jn.x+jn.y<=1}static getInterpolation(t,e,n,s,r,o,a,l){return this.getBarycoord(t,e,n,s,jn)===null?(l.x=0,l.y=0,"z"in l&&(l.z=0),"w"in l&&(l.w=0),null):(l.setScalar(0),l.addScaledVector(r,jn.x),l.addScaledVector(o,jn.y),l.addScaledVector(a,jn.z),l)}static getInterpolatedAttribute(t,e,n,s,r,o){return Zl.setScalar(0),Jl.setScalar(0),Kl.setScalar(0),Zl.fromBufferAttribute(t,e),Jl.fromBufferAttribute(t,n),Kl.fromBufferAttribute(t,s),o.setScalar(0),o.addScaledVector(Zl,r.x),o.addScaledVector(Jl,r.y),o.addScaledVector(Kl,r.z),o}static isFrontFacing(t,e,n,s){return xn.subVectors(n,e),Kn.subVectors(t,e),xn.cross(Kn).dot(s)<0}set(t,e,n){return this.a.copy(t),this.b.copy(e),this.c.copy(n),this}setFromPointsAndIndices(t,e,n,s){return this.a.copy(t[e]),this.b.copy(t[n]),this.c.copy(t[s]),this}setFromAttributeAndIndices(t,e,n,s){return this.a.fromBufferAttribute(t,e),this.b.fromBufferAttribute(t,n),this.c.fromBufferAttribute(t,s),this}clone(){return new this.constructor().copy(this)}copy(t){return this.a.copy(t.a),this.b.copy(t.b),this.c.copy(t.c),this}getArea(){return xn.subVectors(this.c,this.b),Kn.subVectors(this.a,this.b),xn.cross(Kn).length()*.5}getMidpoint(t){return t.addVectors(this.a,this.b).add(this.c).multiplyScalar(1/3)}getNormal(t){return i.getNormal(this.a,this.b,this.c,t)}getPlane(t){return t.setFromCoplanarPoints(this.a,this.b,this.c)}getBarycoord(t,e){return i.getBarycoord(t,this.a,this.b,this.c,e)}getInterpolation(t,e,n,s,r){return i.getInterpolation(t,this.a,this.b,this.c,e,n,s,r)}containsPoint(t){return i.containsPoint(t,this.a,this.b,this.c)}isFrontFacing(t){return i.isFrontFacing(this.a,this.b,this.c,t)}intersectsBox(t){return t.intersectsTriangle(this)}closestPointToPoint(t,e){let n=this.a,s=this.b,r=this.c,o,a;ji.subVectors(s,n),Qi.subVectors(r,n),ql.subVectors(t,n);let l=ji.dot(ql),c=Qi.dot(ql);if(l<=0&&c<=0)return e.copy(n);Yl.subVectors(t,s);let d=ji.dot(Yl),h=Qi.dot(Yl);if(d>=0&&h<=d)return e.copy(s);let u=l*h-d*c;if(u<=0&&l>=0&&d<=0)return o=l/(l-d),e.copy(n).addScaledVector(ji,o);$l.subVectors(t,r);let f=ji.dot($l),m=Qi.dot($l);if(m>=0&&f<=m)return e.copy(r);let y=f*c-l*m;if(y<=0&&c>=0&&m<=0)return a=c/(c-m),e.copy(n).addScaledVector(Qi,a);let g=d*m-f*h;if(g<=0&&h-d>=0&&f-m>=0)return tu.subVectors(r,s),a=(h-d)/(h-d+(f-m)),e.copy(s).addScaledVector(tu,a);let p=1/(g+y+u);return o=y*p,a=u*p,e.copy(n).addScaledVector(ji,o).addScaledVector(Qi,a)}equals(t){return t.a.equals(this.a)&&t.b.equals(this.b)&&t.c.equals(this.c)}},Xe=class{constructor(t=new I(1/0,1/0,1/0),e=new I(-1/0,-1/0,-1/0)){this.isBox3=!0,this.min=t,this.max=e}set(t,e){return this.min.copy(t),this.max.copy(e),this}setFromArray(t){this.makeEmpty();for(let e=0,n=t.length;e<n;e+=3)this.expandByPoint(yn.fromArray(t,e));return this}setFromBufferAttribute(t){this.makeEmpty();for(let e=0,n=t.count;e<n;e++)this.expandByPoint(yn.fromBufferAttribute(t,e));return this}setFromPoints(t){this.makeEmpty();for(let e=0,n=t.length;e<n;e++)this.expandByPoint(t[e]);return this}setFromCenterAndSize(t,e){let n=yn.copy(e).multiplyScalar(.5);return this.min.copy(t).sub(n),this.max.copy(t).add(n),this}setFromObject(t,e=!1){return this.makeEmpty(),this.expandByObject(t,e)}clone(){return new this.constructor().copy(this)}copy(t){return this.min.copy(t.min),this.max.copy(t.max),this}makeEmpty(){return this.min.x=this.min.y=this.min.z=1/0,this.max.x=this.max.y=this.max.z=-1/0,this}isEmpty(){return this.max.x<this.min.x||this.max.y<this.min.y||this.max.z<this.min.z}getCenter(t){return this.isEmpty()?t.set(0,0,0):t.addVectors(this.min,this.max).multiplyScalar(.5)}getSize(t){return this.isEmpty()?t.set(0,0,0):t.subVectors(this.max,this.min)}expandByPoint(t){return this.min.min(t),this.max.max(t),this}expandByVector(t){return this.min.sub(t),this.max.add(t),this}expandByScalar(t){return this.min.addScalar(-t),this.max.addScalar(t),this}expandByObject(t,e=!1){t.updateWorldMatrix(!1,!1);let n=t.geometry;if(n!==void 0){let r=n.getAttribute("position");if(e===!0&&r!==void 0&&t.isInstancedMesh!==!0)for(let o=0,a=r.count;o<a;o++)t.isMesh===!0?t.getVertexPosition(o,yn):yn.fromBufferAttribute(r,o),yn.applyMatrix4(t.matrixWorld),this.expandByPoint(yn);else t.boundingBox!==void 0?(t.boundingBox===null&&t.computeBoundingBox(),xo.copy(t.boundingBox)):(n.boundingBox===null&&n.computeBoundingBox(),xo.copy(n.boundingBox)),xo.applyMatrix4(t.matrixWorld),this.union(xo)}let s=t.children;for(let r=0,o=s.length;r<o;r++)this.expandByObject(s[r],e);return this}containsPoint(t){return t.x>=this.min.x&&t.x<=this.max.x&&t.y>=this.min.y&&t.y<=this.max.y&&t.z>=this.min.z&&t.z<=this.max.z}containsBox(t){return this.min.x<=t.min.x&&t.max.x<=this.max.x&&this.min.y<=t.min.y&&t.max.y<=this.max.y&&this.min.z<=t.min.z&&t.max.z<=this.max.z}getParameter(t,e){return e.set((t.x-this.min.x)/(this.max.x-this.min.x),(t.y-this.min.y)/(this.max.y-this.min.y),(t.z-this.min.z)/(this.max.z-this.min.z))}intersectsBox(t){return t.max.x>=this.min.x&&t.min.x<=this.max.x&&t.max.y>=this.min.y&&t.min.y<=this.max.y&&t.max.z>=this.min.z&&t.min.z<=this.max.z}intersectsSphere(t){return this.clampPoint(t.center,yn),yn.distanceToSquared(t.center)<=t.radius*t.radius}intersectsPlane(t){let e,n;return t.normal.x>0?(e=t.normal.x*this.min.x,n=t.normal.x*this.max.x):(e=t.normal.x*this.max.x,n=t.normal.x*this.min.x),t.normal.y>0?(e+=t.normal.y*this.min.y,n+=t.normal.y*this.max.y):(e+=t.normal.y*this.max.y,n+=t.normal.y*this.min.y),t.normal.z>0?(e+=t.normal.z*this.min.z,n+=t.normal.z*this.max.z):(e+=t.normal.z*this.max.z,n+=t.normal.z*this.min.z),e<=-t.constant&&n>=-t.constant}intersectsTriangle(t){if(this.isEmpty())return!1;this.getCenter(er),yo.subVectors(this.max,er),ts.subVectors(t.a,er),es.subVectors(t.b,er),ns.subVectors(t.c,er),hi.subVectors(es,ts),di.subVectors(ns,es),Ii.subVectors(ts,ns);let e=[0,-hi.z,hi.y,0,-di.z,di.y,0,-Ii.z,Ii.y,hi.z,0,-hi.x,di.z,0,-di.x,Ii.z,0,-Ii.x,-hi.y,hi.x,0,-di.y,di.x,0,-Ii.y,Ii.x,0];return!jl(e,ts,es,ns,yo)||(e=[1,0,0,0,1,0,0,0,1],!jl(e,ts,es,ns,yo))?!1:(_o.crossVectors(hi,di),e=[_o.x,_o.y,_o.z],jl(e,ts,es,ns,yo))}clampPoint(t,e){return e.copy(t).clamp(this.min,this.max)}distanceToPoint(t){return this.clampPoint(t,yn).distanceTo(t)}getBoundingSphere(t){return this.isEmpty()?t.makeEmpty():(this.getCenter(t.center),t.radius=this.getSize(yn).length()*.5),t}intersect(t){return this.min.max(t.min),this.max.min(t.max),this.isEmpty()&&this.makeEmpty(),this}union(t){return this.min.min(t.min),this.max.max(t.max),this}applyMatrix4(t){return this.isEmpty()?this:(Qn[0].set(this.min.x,this.min.y,this.min.z).applyMatrix4(t),Qn[1].set(this.min.x,this.min.y,this.max.z).applyMatrix4(t),Qn[2].set(this.min.x,this.max.y,this.min.z).applyMatrix4(t),Qn[3].set(this.min.x,this.max.y,this.max.z).applyMatrix4(t),Qn[4].set(this.max.x,this.min.y,this.min.z).applyMatrix4(t),Qn[5].set(this.max.x,this.min.y,this.max.z).applyMatrix4(t),Qn[6].set(this.max.x,this.max.y,this.min.z).applyMatrix4(t),Qn[7].set(this.max.x,this.max.y,this.max.z).applyMatrix4(t),this.setFromPoints(Qn),this)}translate(t){return this.min.add(t),this.max.add(t),this}equals(t){return t.min.equals(this.min)&&t.max.equals(this.max)}toJSON(){return{min:this.min.toArray(),max:this.max.toArray()}}fromJSON(t){return this.min.fromArray(t.min),this.max.fromArray(t.max),this}},Qn=[new I,new I,new I,new I,new I,new I,new I,new I],yn=new I,xo=new Xe,ts=new I,es=new I,ns=new I,hi=new I,di=new I,Ii=new I,er=new I,yo=new I,_o=new I,Pi=new I;function jl(i,t,e,n,s){for(let r=0,o=i.length-3;r<=o;r+=3){Pi.fromArray(i,r);let a=s.x*Math.abs(Pi.x)+s.y*Math.abs(Pi.y)+s.z*Math.abs(Pi.z),l=t.dot(Pi),c=e.dot(Pi),d=n.dot(Pi);if(Math.max(-Math.max(l,c,d),Math.min(l,c,d))>a)return!1}return!0}var Re=new I,vo=new at,vf=0,Ke=class extends Un{constructor(t,e,n=!1){if(super(),Array.isArray(t))throw new TypeError("THREE.BufferAttribute: array should be a Typed Array.");this.isBufferAttribute=!0,Object.defineProperty(this,"id",{value:vf++}),this.name="",this.array=t,this.itemSize=e,this.count=t!==void 0?t.length/e:0,this.normalized=n,this.usage=Vc,this.updateRanges=[],this.gpuType=wn,this.version=0}onUploadCallback(){}set needsUpdate(t){t===!0&&this.version++}setUsage(t){return this.usage=t,this}addUpdateRange(t,e){this.updateRanges.push({start:t,count:e})}clearUpdateRanges(){this.updateRanges.length=0}copy(t){return this.name=t.name,this.array=new t.array.constructor(t.array),this.itemSize=t.itemSize,this.count=t.count,this.normalized=t.normalized,this.usage=t.usage,this.gpuType=t.gpuType,this}copyAt(t,e,n){t*=this.itemSize,n*=e.itemSize;for(let s=0,r=this.itemSize;s<r;s++)this.array[t+s]=e.array[n+s];return this}copyArray(t){return this.array.set(t),this}applyMatrix3(t){if(this.itemSize===2)for(let e=0,n=this.count;e<n;e++)vo.fromBufferAttribute(this,e),vo.applyMatrix3(t),this.setXY(e,vo.x,vo.y);else if(this.itemSize===3)for(let e=0,n=this.count;e<n;e++)Re.fromBufferAttribute(this,e),Re.applyMatrix3(t),this.setXYZ(e,Re.x,Re.y,Re.z);return this}applyMatrix4(t){for(let e=0,n=this.count;e<n;e++)Re.fromBufferAttribute(this,e),Re.applyMatrix4(t),this.setXYZ(e,Re.x,Re.y,Re.z);return this}applyNormalMatrix(t){for(let e=0,n=this.count;e<n;e++)Re.fromBufferAttribute(this,e),Re.applyNormalMatrix(t),this.setXYZ(e,Re.x,Re.y,Re.z);return this}transformDirection(t){for(let e=0,n=this.count;e<n;e++)Re.fromBufferAttribute(this,e),Re.transformDirection(t),this.setXYZ(e,Re.x,Re.y,Re.z);return this}set(t,e=0){return this.array.set(t,e),this}getComponent(t,e){let n=this.array[t*this.itemSize+e];return this.normalized&&(n=_n(n,this.array)),n}setComponent(t,e,n){return this.normalized&&(n=de(n,this.array)),this.array[t*this.itemSize+e]=n,this}getX(t){let e=this.array[t*this.itemSize];return this.normalized&&(e=_n(e,this.array)),e}setX(t,e){return this.normalized&&(e=de(e,this.array)),this.array[t*this.itemSize]=e,this}getY(t){let e=this.array[t*this.itemSize+1];return this.normalized&&(e=_n(e,this.array)),e}setY(t,e){return this.normalized&&(e=de(e,this.array)),this.array[t*this.itemSize+1]=e,this}getZ(t){let e=this.array[t*this.itemSize+2];return this.normalized&&(e=_n(e,this.array)),e}setZ(t,e){return this.normalized&&(e=de(e,this.array)),this.array[t*this.itemSize+2]=e,this}getW(t){let e=this.array[t*this.itemSize+3];return this.normalized&&(e=_n(e,this.array)),e}setW(t,e){return this.normalized&&(e=de(e,this.array)),this.array[t*this.itemSize+3]=e,this}setXY(t,e,n){return t*=this.itemSize,this.normalized&&(e=de(e,this.array),n=de(n,this.array)),this.array[t+0]=e,this.array[t+1]=n,this}setXYZ(t,e,n,s){return t*=this.itemSize,this.normalized&&(e=de(e,this.array),n=de(n,this.array),s=de(s,this.array)),this.array[t+0]=e,this.array[t+1]=n,this.array[t+2]=s,this}setXYZW(t,e,n,s,r){return t*=this.itemSize,this.normalized&&(e=de(e,this.array),n=de(n,this.array),s=de(s,this.array),r=de(r,this.array)),this.array[t+0]=e,this.array[t+1]=n,this.array[t+2]=s,this.array[t+3]=r,this}onUpload(t){return this.onUploadCallback=t,this}clone(){return new this.constructor(this.array,this.itemSize).copy(this)}toJSON(){let t={itemSize:this.itemSize,type:this.array.constructor.name,array:Array.from(this.array),normalized:this.normalized};return t.name=this.name,t.usage=this.usage,t.gpuType=this.gpuType,t}dispose(){this.dispatchEvent({type:"dispose"})}};var xr=class extends Ke{constructor(t,e,n){super(new Uint16Array(t),e,n)}};var yr=class extends Ke{constructor(t,e,n){super(new Uint32Array(t),e,n)}};var jt=class extends Ke{constructor(t,e,n){super(new Float32Array(t),e,n)}},bf=new Xe,nr=new I,Ql=new I,Bn=class{constructor(t=new I,e=-1){this.isSphere=!0,this.center=t,this.radius=e}set(t,e){return this.center.copy(t),this.radius=e,this}setFromPoints(t,e){let n=this.center;e!==void 0?n.copy(e):bf.setFromPoints(t).getCenter(n);let s=0;for(let r=0,o=t.length;r<o;r++)s=Math.max(s,n.distanceToSquared(t[r]));return this.radius=Math.sqrt(s),this}copy(t){return this.center.copy(t.center),this.radius=t.radius,this}isEmpty(){return this.radius<0}makeEmpty(){return this.center.set(0,0,0),this.radius=-1,this}containsPoint(t){return t.distanceToSquared(this.center)<=this.radius*this.radius}distanceToPoint(t){return t.distanceTo(this.center)-this.radius}intersectsSphere(t){let e=this.radius+t.radius;return t.center.distanceToSquared(this.center)<=e*e}intersectsBox(t){return t.intersectsSphere(this)}intersectsPlane(t){return Math.abs(t.distanceToPoint(this.center))<=this.radius}clampPoint(t,e){let n=this.center.distanceToSquared(t);return e.copy(t),n>this.radius*this.radius&&(e.sub(this.center).normalize(),e.multiplyScalar(this.radius).add(this.center)),e}getBoundingBox(t){return this.isEmpty()?(t.makeEmpty(),t):(t.set(this.center,this.center),t.expandByScalar(this.radius),t)}applyMatrix4(t){return this.center.applyMatrix4(t),this.radius=this.radius*t.getMaxScaleOnAxis(),this}translate(t){return this.center.add(t),this}expandByPoint(t){if(this.isEmpty())return this.center.copy(t),this.radius=0,this;nr.subVectors(t,this.center);let e=nr.lengthSq();if(e>this.radius*this.radius){let n=Math.sqrt(e),s=(n-this.radius)*.5;this.center.addScaledVector(nr,s/n),this.radius+=s}return this}union(t){return t.isEmpty()?this:this.isEmpty()?(this.copy(t),this):(this.center.equals(t.center)===!0?this.radius=Math.max(this.radius,t.radius):(Ql.subVectors(t.center,this.center).setLength(t.radius),this.expandByPoint(nr.copy(t.center).add(Ql)),this.expandByPoint(nr.copy(t.center).sub(Ql))),this)}equals(t){return t.center.equals(this.center)&&t.radius===this.radius}clone(){return new this.constructor().copy(this)}toJSON(){return{radius:this.radius,center:this.center.toArray()}}fromJSON(t){return this.radius=t.radius,this.center.fromArray(t.center),this}},Mf=0,un=new re,tc=new Ue,is=new I,rn=new Xe,ir=new Xe,Le=new I,fe=class i extends Un{constructor(){super(),this.isBufferGeometry=!0,Object.defineProperty(this,"id",{value:Mf++}),this.uuid=Ln(),this.name="",this.type="BufferGeometry",this.index=null,this.indirect=null,this.indirectOffset=0,this.attributes={},this.morphAttributes={},this.morphTargetsRelative=!1,this.groups=[],this.boundingBox=null,this.boundingSphere=null,this.drawRange={start:0,count:1/0},this.userData={},this._transformed=!1}getIndex(){return this.index}setIndex(t){return Array.isArray(t)?this.index=new(Xd(t)?yr:xr)(t,1):this.index=t,this}setIndirect(t,e=0){return this.indirect=t,this.indirectOffset=e,this}getIndirect(){return this.indirect}getAttribute(t){return this.attributes[t]}setAttribute(t,e){return this.attributes[t]=e,this}deleteAttribute(t){return delete this.attributes[t],this}hasAttribute(t){return this.attributes[t]!==void 0}addGroup(t,e,n=0){this.groups.push({start:t,count:e,materialIndex:n})}clearGroups(){this.groups=[]}setDrawRange(t,e){this.drawRange.start=t,this.drawRange.count=e}applyMatrix4(t){let e=this.attributes.position;e!==void 0&&(e.applyMatrix4(t),e.needsUpdate=!0);let n=this.attributes.normal;if(n!==void 0){let r=new Kt().getNormalMatrix(t);n.applyNormalMatrix(r),n.needsUpdate=!0}let s=this.attributes.tangent;return s!==void 0&&(s.transformDirection(t),s.needsUpdate=!0),this.boundingBox!==null&&this.computeBoundingBox(),this.boundingSphere!==null&&this.computeBoundingSphere(),this._transformed=!0,this}applyQuaternion(t){return un.makeRotationFromQuaternion(t),this.applyMatrix4(un),this}rotateX(t){return un.makeRotationX(t),this.applyMatrix4(un),this}rotateY(t){return un.makeRotationY(t),this.applyMatrix4(un),this}rotateZ(t){return un.makeRotationZ(t),this.applyMatrix4(un),this}translate(t,e,n){return un.makeTranslation(t,e,n),this.applyMatrix4(un),this}scale(t,e,n){return un.makeScale(t,e,n),this.applyMatrix4(un),this}lookAt(t){return tc.lookAt(t),tc.updateMatrix(),this.applyMatrix4(tc.matrix),this}center(){return this.computeBoundingBox(),this.boundingBox.getCenter(is).negate(),this.translate(is.x,is.y,is.z),this}setFromPoints(t){let e=this.getAttribute("position");if(e===void 0){let n=[];for(let s=0,r=t.length;s<r;s++){let o=t[s];n.push(o.x,o.y,o.z||0)}this.setAttribute("position",new jt(n,3))}else{let n=Math.min(t.length,e.count);for(let s=0;s<n;s++){let r=t[s];e.setXYZ(s,r.x,r.y,r.z||0)}t.length>e.count&&Yt("BufferGeometry: Buffer size too small for points data. Use .dispose() and create a new geometry."),e.needsUpdate=!0}return this}computeBoundingBox(){this.boundingBox===null&&(this.boundingBox=new Xe);let t=this.attributes.position,e=this.morphAttributes.position;if(t&&t.isGLBufferAttribute){$t("BufferGeometry.computeBoundingBox(): GLBufferAttribute requires a manual bounding box.",this),this.boundingBox.set(new I(-1/0,-1/0,-1/0),new I(1/0,1/0,1/0));return}if(t!==void 0){if(this.boundingBox.setFromBufferAttribute(t),e)for(let n=0,s=e.length;n<s;n++){let r=e[n];rn.setFromBufferAttribute(r),this.morphTargetsRelative?(Le.addVectors(this.boundingBox.min,rn.min),this.boundingBox.expandByPoint(Le),Le.addVectors(this.boundingBox.max,rn.max),this.boundingBox.expandByPoint(Le)):(this.boundingBox.expandByPoint(rn.min),this.boundingBox.expandByPoint(rn.max))}}else this.boundingBox.makeEmpty();(isNaN(this.boundingBox.min.x)||isNaN(this.boundingBox.min.y)||isNaN(this.boundingBox.min.z))&&$t('BufferGeometry.computeBoundingBox(): Computed min/max have NaN values. The "position" attribute is likely to have NaN values.',this)}computeBoundingSphere(){this.boundingSphere===null&&(this.boundingSphere=new Bn);let t=this.attributes.position,e=this.morphAttributes.position;if(t&&t.isGLBufferAttribute){$t("BufferGeometry.computeBoundingSphere(): GLBufferAttribute requires a manual bounding sphere.",this),this.boundingSphere.set(new I,1/0);return}if(t){let n=this.boundingSphere.center;if(rn.setFromBufferAttribute(t),e)for(let r=0,o=e.length;r<o;r++){let a=e[r];ir.setFromBufferAttribute(a),this.morphTargetsRelative?(Le.addVectors(rn.min,ir.min),rn.expandByPoint(Le),Le.addVectors(rn.max,ir.max),rn.expandByPoint(Le)):(rn.expandByPoint(ir.min),rn.expandByPoint(ir.max))}rn.getCenter(n);let s=0;for(let r=0,o=t.count;r<o;r++)Le.fromBufferAttribute(t,r),s=Math.max(s,n.distanceToSquared(Le));if(e)for(let r=0,o=e.length;r<o;r++){let a=e[r],l=this.morphTargetsRelative;for(let c=0,d=a.count;c<d;c++)Le.fromBufferAttribute(a,c),l&&(is.fromBufferAttribute(t,c),Le.add(is)),s=Math.max(s,n.distanceToSquared(Le))}this.boundingSphere.radius=Math.sqrt(s),isNaN(this.boundingSphere.radius)&&$t('BufferGeometry.computeBoundingSphere(): Computed radius is NaN. The "position" attribute is likely to have NaN values.',this)}}computeTangents(){let t=this.index,e=this.attributes;if(t===null||e.position===void 0||e.normal===void 0||e.uv===void 0){$t("BufferGeometry: .computeTangents() failed. Missing required attributes (index, position, normal or uv)");return}let n=e.position,s=e.normal,r=e.uv,o=this.getAttribute("tangent");(o===void 0||o.count!==n.count)&&(o=new Ke(new Float32Array(4*n.count),4),this.setAttribute("tangent",o));let a=[],l=[];for(let b=0;b<n.count;b++)a[b]=new I,l[b]=new I;let c=new I,d=new I,h=new I,u=new at,f=new at,m=new at,y=new I,g=new I;function p(b,T,C){c.fromBufferAttribute(n,b),d.fromBufferAttribute(n,T),h.fromBufferAttribute(n,C),u.fromBufferAttribute(r,b),f.fromBufferAttribute(r,T),m.fromBufferAttribute(r,C),d.sub(c),h.sub(c),f.sub(u),m.sub(u);let N=1/(f.x*m.y-m.x*f.y);isFinite(N)&&(y.copy(d).multiplyScalar(m.y).addScaledVector(h,-f.y).multiplyScalar(N),g.copy(h).multiplyScalar(f.x).addScaledVector(d,-m.x).multiplyScalar(N),a[b].add(y),a[T].add(y),a[C].add(y),l[b].add(g),l[T].add(g),l[C].add(g))}let M=this.groups;M.length===0&&(M=[{start:0,count:t.count}]);for(let b=0,T=M.length;b<T;++b){let C=M[b],N=C.start,F=C.count;for(let z=N,L=N+F;z<L;z+=3)p(t.getX(z+0),t.getX(z+1),t.getX(z+2))}let E=new I,x=new I,_=new I,S=new I;function A(b){_.fromBufferAttribute(s,b),S.copy(_);let T=a[b];E.copy(T),E.sub(_.multiplyScalar(_.dot(T))).normalize(),x.crossVectors(S,T);let N=x.dot(l[b])<0?-1:1;o.setXYZW(b,E.x,E.y,E.z,N)}for(let b=0,T=M.length;b<T;++b){let C=M[b],N=C.start,F=C.count;for(let z=N,L=N+F;z<L;z+=3)A(t.getX(z+0)),A(t.getX(z+1)),A(t.getX(z+2))}this._transformed=!0}computeVertexNormals(){let t=this.index,e=this.getAttribute("position");if(e!==void 0){let n=this.getAttribute("normal");if(n===void 0||n.count!==e.count)n=new Ke(new Float32Array(e.count*3),3),this.setAttribute("normal",n);else for(let u=0,f=n.count;u<f;u++)n.setXYZ(u,0,0,0);let s=new I,r=new I,o=new I,a=new I,l=new I,c=new I,d=new I,h=new I;if(t)for(let u=0,f=t.count;u<f;u+=3){let m=t.getX(u+0),y=t.getX(u+1),g=t.getX(u+2);s.fromBufferAttribute(e,m),r.fromBufferAttribute(e,y),o.fromBufferAttribute(e,g),d.subVectors(o,r),h.subVectors(s,r),d.cross(h),a.fromBufferAttribute(n,m),l.fromBufferAttribute(n,y),c.fromBufferAttribute(n,g),a.add(d),l.add(d),c.add(d),n.setXYZ(m,a.x,a.y,a.z),n.setXYZ(y,l.x,l.y,l.z),n.setXYZ(g,c.x,c.y,c.z)}else for(let u=0,f=e.count;u<f;u+=3)s.fromBufferAttribute(e,u+0),r.fromBufferAttribute(e,u+1),o.fromBufferAttribute(e,u+2),d.subVectors(o,r),h.subVectors(s,r),d.cross(h),n.setXYZ(u+0,d.x,d.y,d.z),n.setXYZ(u+1,d.x,d.y,d.z),n.setXYZ(u+2,d.x,d.y,d.z);this.normalizeNormals(),n.needsUpdate=!0}}normalizeNormals(){let t=this.attributes.normal;for(let e=0,n=t.count;e<n;e++)Le.fromBufferAttribute(t,e),Le.normalize(),t.setXYZ(e,Le.x,Le.y,Le.z)}toNonIndexed(){function t(a,l){let c=a.array,d=a.itemSize,h=a.normalized,u=new c.constructor(l.length*d),f=0,m=0;for(let y=0,g=l.length;y<g;y++){a.isInterleavedBufferAttribute?f=l[y]*a.data.stride+a.offset:f=l[y]*d;for(let p=0;p<d;p++)u[m++]=c[f++]}return new Ke(u,d,h)}if(this.index===null)return Yt("BufferGeometry.toNonIndexed(): BufferGeometry is already non-indexed."),this;let e=new i,n=this.index.array,s=this.attributes;for(let a in s){let l=s[a],c=t(l,n);e.setAttribute(a,c)}let r=this.morphAttributes;for(let a in r){let l=[],c=r[a];for(let d=0,h=c.length;d<h;d++){let u=c[d],f=t(u,n);l.push(f)}e.morphAttributes[a]=l}e.morphTargetsRelative=this.morphTargetsRelative;let o=this.groups;for(let a=0,l=o.length;a<l;a++){let c=o[a];e.addGroup(c.start,c.count,c.materialIndex)}return e}toJSON(){let t={metadata:{version:4.7,type:"BufferGeometry",generator:"BufferGeometry.toJSON"}};if(t.uuid=this.uuid,t.type=this.parameters!==void 0&&this._transformed===!0?"BufferGeometry":this.type,t.name=this.name,Object.keys(this.userData).length>0&&(t.userData=this.userData),this.parameters!==void 0&&this._transformed!==!0){let l=this.parameters;for(let c in l)l[c]!==void 0&&(t[c]=l[c]);return t}t.data={attributes:{}};let e=this.index;e!==null&&(t.data.index={type:e.array.constructor.name,array:Array.prototype.slice.call(e.array)});let n=this.attributes;for(let l in n){let c=n[l];t.data.attributes[l]=c.toJSON(t.data)}let s={},r=!1;for(let l in this.morphAttributes){let c=this.morphAttributes[l],d=[];for(let h=0,u=c.length;h<u;h++){let f=c[h];d.push(f.toJSON(t.data))}d.length>0&&(s[l]=d,r=!0)}r&&(t.data.morphAttributes=s,t.data.morphTargetsRelative=this.morphTargetsRelative);let o=this.groups;o.length>0&&(t.data.groups=JSON.parse(JSON.stringify(o)));let a=this.boundingSphere;return a!==null&&(t.data.boundingSphere=a.toJSON()),t}clone(){return new this.constructor().copy(this)}copy(t){this.index=null,this.attributes={},this.morphAttributes={},this.groups=[],this.boundingBox=null,this.boundingSphere=null;let e={};this.name=t.name;let n=t.index;n!==null&&this.setIndex(n.clone());let s=t.attributes;for(let c in s){let d=s[c];this.setAttribute(c,d.clone(e))}let r=t.morphAttributes;for(let c in r){let d=[],h=r[c];for(let u=0,f=h.length;u<f;u++)d.push(h[u].clone(e));this.morphAttributes[c]=d}this.morphTargetsRelative=t.morphTargetsRelative;let o=t.groups;for(let c=0,d=o.length;c<d;c++){let h=o[c];this.addGroup(h.start,h.count,h.materialIndex)}let a=t.boundingBox;a!==null&&(this.boundingBox=a.clone());let l=t.boundingSphere;return l!==null&&(this.boundingSphere=l.clone()),this.drawRange.start=t.drawRange.start,this.drawRange.count=t.drawRange.count,this.userData=t.userData,this._transformed=t._transformed,this}dispose(){this.dispatchEvent({type:"dispose"})}},Ss=class{constructor(t,e){this.isInterleavedBuffer=!0,this.array=t,this.stride=e,this.count=t!==void 0?t.length/e:0,this.usage=Vc,this.updateRanges=[],this.version=0,this.uuid=Ln()}onUploadCallback(){}set needsUpdate(t){t===!0&&this.version++}setUsage(t){return this.usage=t,this}addUpdateRange(t,e){this.updateRanges.push({start:t,count:e})}clearUpdateRanges(){this.updateRanges.length=0}copy(t){return this.array=new t.array.constructor(t.array),this.count=t.count,this.stride=t.stride,this.usage=t.usage,this}copyAt(t,e,n){t*=this.stride,n*=e.stride;for(let s=0,r=this.stride;s<r;s++)this.array[t+s]=e.array[n+s];return this}set(t,e=0){return this.array.set(t,e),this}clone(t){t.arrayBuffers===void 0&&(t.arrayBuffers={}),this.array.buffer._uuid===void 0&&(this.array.buffer._uuid=Ln()),t.arrayBuffers[this.array.buffer._uuid]===void 0&&(t.arrayBuffers[this.array.buffer._uuid]=this.array.slice(0).buffer);let e=new this.array.constructor(t.arrayBuffers[this.array.buffer._uuid]),n=new this.constructor(e,this.stride);return n.setUsage(this.usage),n}onUpload(t){return this.onUploadCallback=t,this}toJSON(t){t.arrayBuffers===void 0&&(t.arrayBuffers={}),this.array.buffer._uuid===void 0&&(this.array.buffer._uuid=Ln()),t.arrayBuffers[this.array.buffer._uuid]===void 0&&(t.arrayBuffers[this.array.buffer._uuid]=Array.from(new Uint32Array(this.array.buffer)));let e={uuid:this.uuid,buffer:this.array.buffer._uuid,type:this.array.constructor.name,stride:this.stride};return e.usage=this.usage,e}},Ze=new I,tn=class i{constructor(t,e,n,s=!1){this.isInterleavedBufferAttribute=!0,this.name="",this.data=t,this.itemSize=e,this.offset=n,this.normalized=s}get count(){return this.data.count}get array(){return this.data.array}set needsUpdate(t){this.data.needsUpdate=t}applyMatrix4(t){for(let e=0,n=this.data.count;e<n;e++)Ze.fromBufferAttribute(this,e),Ze.applyMatrix4(t),this.setXYZ(e,Ze.x,Ze.y,Ze.z);return this}applyNormalMatrix(t){for(let e=0,n=this.count;e<n;e++)Ze.fromBufferAttribute(this,e),Ze.applyNormalMatrix(t),this.setXYZ(e,Ze.x,Ze.y,Ze.z);return this}transformDirection(t){for(let e=0,n=this.count;e<n;e++)Ze.fromBufferAttribute(this,e),Ze.transformDirection(t),this.setXYZ(e,Ze.x,Ze.y,Ze.z);return this}getComponent(t,e){let n=this.array[t*this.data.stride+this.offset+e];return this.normalized&&(n=_n(n,this.array)),n}setComponent(t,e,n){return this.normalized&&(n=de(n,this.array)),this.data.array[t*this.data.stride+this.offset+e]=n,this}setX(t,e){return this.normalized&&(e=de(e,this.array)),this.data.array[t*this.data.stride+this.offset]=e,this}setY(t,e){return this.normalized&&(e=de(e,this.array)),this.data.array[t*this.data.stride+this.offset+1]=e,this}setZ(t,e){return this.normalized&&(e=de(e,this.array)),this.data.array[t*this.data.stride+this.offset+2]=e,this}setW(t,e){return this.normalized&&(e=de(e,this.array)),this.data.array[t*this.data.stride+this.offset+3]=e,this}getX(t){let e=this.data.array[t*this.data.stride+this.offset];return this.normalized&&(e=_n(e,this.array)),e}getY(t){let e=this.data.array[t*this.data.stride+this.offset+1];return this.normalized&&(e=_n(e,this.array)),e}getZ(t){let e=this.data.array[t*this.data.stride+this.offset+2];return this.normalized&&(e=_n(e,this.array)),e}getW(t){let e=this.data.array[t*this.data.stride+this.offset+3];return this.normalized&&(e=_n(e,this.array)),e}setXY(t,e,n){return t=t*this.data.stride+this.offset,this.normalized&&(e=de(e,this.array),n=de(n,this.array)),this.data.array[t+0]=e,this.data.array[t+1]=n,this}setXYZ(t,e,n,s){return t=t*this.data.stride+this.offset,this.normalized&&(e=de(e,this.array),n=de(n,this.array),s=de(s,this.array)),this.data.array[t+0]=e,this.data.array[t+1]=n,this.data.array[t+2]=s,this}setXYZW(t,e,n,s,r){return t=t*this.data.stride+this.offset,this.normalized&&(e=de(e,this.array),n=de(n,this.array),s=de(s,this.array),r=de(r,this.array)),this.data.array[t+0]=e,this.data.array[t+1]=n,this.data.array[t+2]=s,this.data.array[t+3]=r,this}clone(t){if(t===void 0){pr("InterleavedBufferAttribute.clone(): Cloning an interleaved buffer attribute will de-interleave buffer data.");let e=[];for(let n=0;n<this.count;n++){let s=n*this.data.stride+this.offset;for(let r=0;r<this.itemSize;r++)e.push(this.data.array[s+r])}return new Ke(new this.array.constructor(e),this.itemSize,this.normalized)}else return t.interleavedBuffers===void 0&&(t.interleavedBuffers={}),t.interleavedBuffers[this.data.uuid]===void 0&&(t.interleavedBuffers[this.data.uuid]=this.data.clone(t)),new i(t.interleavedBuffers[this.data.uuid],this.itemSize,this.offset,this.normalized)}toJSON(t){if(t===void 0){pr("InterleavedBufferAttribute.toJSON(): Serializing an interleaved buffer attribute will de-interleave buffer data.");let e=[];for(let n=0;n<this.count;n++){let s=n*this.data.stride+this.offset;for(let r=0;r<this.itemSize;r++)e.push(this.data.array[s+r])}return{itemSize:this.itemSize,type:this.array.constructor.name,array:e,normalized:this.normalized}}else return t.interleavedBuffers===void 0&&(t.interleavedBuffers={}),t.interleavedBuffers[this.data.uuid]===void 0&&(t.interleavedBuffers[this.data.uuid]=this.data.toJSON(t)),{isInterleavedBufferAttribute:!0,itemSize:this.itemSize,data:this.data.uuid,offset:this.offset,normalized:this.normalized}}},ec=new I,Sf=new I,wf=new Kt,on=class{constructor(t=new I(1,0,0),e=0){this.isPlane=!0,this.normal=t,this.constant=e}set(t,e){return this.normal.copy(t),this.constant=e,this}setComponents(t,e,n,s){return this.normal.set(t,e,n),this.constant=s,this}setFromNormalAndCoplanarPoint(t,e){return this.normal.copy(t),this.constant=-e.dot(this.normal),this}setFromCoplanarPoints(t,e,n){let s=ec.subVectors(n,e).cross(Sf.subVectors(t,e)).normalize();return this.setFromNormalAndCoplanarPoint(s,t),this}copy(t){return this.normal.copy(t.normal),this.constant=t.constant,this}normalize(){let t=1/this.normal.length();return this.normal.multiplyScalar(t),this.constant*=t,this}negate(){return this.constant*=-1,this.normal.negate(),this}distanceToPoint(t){return this.normal.dot(t)+this.constant}distanceToSphere(t){return this.distanceToPoint(t.center)-t.radius}projectPoint(t,e){return e.copy(t).addScaledVector(this.normal,-this.distanceToPoint(t))}intersectLine(t,e,n=!0){let s=t.delta(ec),r=this.normal.dot(s);if(r===0)return this.distanceToPoint(t.start)===0?e.copy(t.start):null;let o=-(t.start.dot(this.normal)+this.constant)/r;return n===!0&&(o<0||o>1)?null:e.copy(t.start).addScaledVector(s,o)}intersectsLine(t){let e=this.distanceToPoint(t.start),n=this.distanceToPoint(t.end);return e<0&&n>0||n<0&&e>0}intersectsBox(t){return t.intersectsPlane(this)}intersectsSphere(t){return t.intersectsPlane(this)}coplanarPoint(t){return t.copy(this.normal).multiplyScalar(-this.constant)}applyMatrix4(t,e){let n=e||wf.getNormalMatrix(t),s=this.coplanarPoint(ec).applyMatrix4(t),r=this.normal.applyMatrix3(n).normalize();return this.constant=-s.dot(r),this}translate(t){return this.constant-=t.dot(this.normal),this}equals(t){return t.normal.equals(this.normal)&&t.constant===this.constant}clone(){return new this.constructor().copy(this)}toJSON(){return{normal:this.normal.toArray(),constant:this.constant}}fromJSON(t){return this.normal.fromArray(t.normal),this.constant=t.constant,this}},Ef=0,On=class extends Un{constructor(){super(),this.isMaterial=!0,Object.defineProperty(this,"id",{value:Ef++}),this.uuid=Ln(),this.name="",this.type="Material",this.blending=Hn,this.side=bi,this.vertexColors=!1,this.opacity=1,this.transparent=!1,this.alphaHash=!1,this.blendSrc=Yr,this.blendDst=$r,this.blendEquation=zi,this.blendSrcAlpha=null,this.blendDstAlpha=null,this.blendEquationAlpha=null,this.blendColor=new Xt(0,0,0),this.blendAlpha=0,this.depthFunc=gs,this.depthTest=!0,this.depthWrite=!0,this.stencilWriteMask=255,this.stencilFunc=Xu,this.stencilRef=0,this.stencilFuncMask=255,this.stencilFail=Wo,this.stencilZFail=Wo,this.stencilZPass=Wo,this.stencilWrite=!1,this.clippingPlanes=null,this.clipIntersection=!1,this.clipShadows=!1,this.shadowSide=null,this.colorWrite=!0,this.precision=null,this.polygonOffset=!1,this.polygonOffsetFactor=0,this.polygonOffsetUnits=0,this.dithering=!1,this.alphaToCoverage=!1,this.premultipliedAlpha=!1,this.forceSinglePass=!1,this.allowOverride=!0,this.visible=!0,this.toneMapped=!0,this.userData={},this.version=0,this._alphaTest=0}get alphaTest(){return this._alphaTest}set alphaTest(t){this._alphaTest>0!=t>0&&this.version++,this._alphaTest=t}onBeforeRender(){}onBeforeCompile(){}customProgramCacheKey(){return this.onBeforeCompile.toString()}setValues(t){if(t!==void 0)for(let e in t){let n=t[e];if(n===void 0){Yt(`Material: parameter '${e}' has value of undefined.`);continue}let s=this[e];if(s===void 0){Yt(`Material: '${e}' is not a property of THREE.${this.type}.`);continue}s&&s.isColor?s.set(n):s&&s.isVector2&&n&&n.isVector2||s&&s.isEuler&&n&&n.isEuler||s&&s.isVector3&&n&&n.isVector3?s.copy(n):this[e]=n}}toJSON(t){let e=t===void 0||typeof t=="string";e&&(t={textures:{},images:{}});let n={metadata:{version:4.7,type:"Material",generator:"Material.toJSON"}};n.uuid=this.uuid,n.type=this.type,n.blending=this.blending,n.side=this.side,n.shadowSide=this.shadowSide,n.vertexColors=this.vertexColors,n.opacity=this.opacity,n.transparent=this.transparent,n.blendSrc=this.blendSrc,n.blendDst=this.blendDst,n.blendEquation=this.blendEquation,n.blendSrcAlpha=this.blendSrcAlpha,n.blendDstAlpha=this.blendDstAlpha,n.blendEquationAlpha=this.blendEquationAlpha,n.blendColor=this.blendColor.getHex(),n.blendAlpha=this.blendAlpha,n.depthFunc=this.depthFunc,n.depthTest=this.depthTest,n.depthWrite=this.depthWrite,n.colorWrite=this.colorWrite,n.clipIntersection=this.clipIntersection,n.clipShadows=this.clipShadows,n.stencilWriteMask=this.stencilWriteMask,n.stencilFunc=this.stencilFunc,n.stencilRef=this.stencilRef,n.stencilFuncMask=this.stencilFuncMask,n.stencilFail=this.stencilFail,n.stencilZFail=this.stencilZFail,n.stencilZPass=this.stencilZPass,n.stencilWrite=this.stencilWrite,n.polygonOffset=this.polygonOffset,n.polygonOffsetFactor=this.polygonOffsetFactor,n.polygonOffsetUnits=this.polygonOffsetUnits,n.dithering=this.dithering,n.alphaTest=this.alphaTest,n.alphaHash=this.alphaHash,n.alphaToCoverage=this.alphaToCoverage,n.premultipliedAlpha=this.premultipliedAlpha,n.forceSinglePass=this.forceSinglePass,n.allowOverride=this.allowOverride,n.visible=this.visible,n.toneMapped=this.toneMapped,n.name=this.name,this.color&&this.color.isColor&&(n.color=this.color.getHex()),this.roughness!==void 0&&(n.roughness=this.roughness),this.metalness!==void 0&&(n.metalness=this.metalness),this.sheen!==void 0&&(n.sheen=this.sheen),this.sheenColor&&this.sheenColor.isColor&&(n.sheenColor=this.sheenColor.getHex()),this.sheenRoughness!==void 0&&(n.sheenRoughness=this.sheenRoughness),this.emissive&&this.emissive.isColor&&(n.emissive=this.emissive.getHex()),this.emissiveIntensity!==void 0&&(n.emissiveIntensity=this.emissiveIntensity),this.specular&&this.specular.isColor&&(n.specular=this.specular.getHex()),this.specularIntensity!==void 0&&(n.specularIntensity=this.specularIntensity),this.specularColor&&this.specularColor.isColor&&(n.specularColor=this.specularColor.getHex()),this.shininess!==void 0&&(n.shininess=this.shininess),this.clearcoat!==void 0&&(n.clearcoat=this.clearcoat),this.clearcoatRoughness!==void 0&&(n.clearcoatRoughness=this.clearcoatRoughness),this.clearcoatMap&&this.clearcoatMap.isTexture&&(n.clearcoatMap=this.clearcoatMap.toJSON(t).uuid),this.clearcoatRoughnessMap&&this.clearcoatRoughnessMap.isTexture&&(n.clearcoatRoughnessMap=this.clearcoatRoughnessMap.toJSON(t).uuid),this.clearcoatNormalMap&&this.clearcoatNormalMap.isTexture&&(n.clearcoatNormalMap=this.clearcoatNormalMap.toJSON(t).uuid,n.clearcoatNormalScale=this.clearcoatNormalScale.toArray()),this.sheenColorMap&&this.sheenColorMap.isTexture&&(n.sheenColorMap=this.sheenColorMap.toJSON(t).uuid),this.sheenRoughnessMap&&this.sheenRoughnessMap.isTexture&&(n.sheenRoughnessMap=this.sheenRoughnessMap.toJSON(t).uuid),this.dispersion!==void 0&&(n.dispersion=this.dispersion),this.retroreflectivity!==void 0&&(n.retroreflectivity=this.retroreflectivity),this.iridescence!==void 0&&(n.iridescence=this.iridescence),this.iridescenceIOR!==void 0&&(n.iridescenceIOR=this.iridescenceIOR),this.iridescenceThicknessRange!==void 0&&(n.iridescenceThicknessRange=this.iridescenceThicknessRange),this.iridescenceMap&&this.iridescenceMap.isTexture&&(n.iridescenceMap=this.iridescenceMap.toJSON(t).uuid),this.iridescenceThicknessMap&&this.iridescenceThicknessMap.isTexture&&(n.iridescenceThicknessMap=this.iridescenceThicknessMap.toJSON(t).uuid),this.anisotropy!==void 0&&(n.anisotropy=this.anisotropy),this.anisotropyRotation!==void 0&&(n.anisotropyRotation=this.anisotropyRotation),this.anisotropyMap&&this.anisotropyMap.isTexture&&(n.anisotropyMap=this.anisotropyMap.toJSON(t).uuid),this.map&&this.map.isTexture&&(n.map=this.map.toJSON(t).uuid),this.matcap&&this.matcap.isTexture&&(n.matcap=this.matcap.toJSON(t).uuid),this.alphaMap&&this.alphaMap.isTexture&&(n.alphaMap=this.alphaMap.toJSON(t).uuid),this.lightMap&&this.lightMap.isTexture&&(n.lightMap=this.lightMap.toJSON(t).uuid,n.lightMapIntensity=this.lightMapIntensity),this.aoMap&&this.aoMap.isTexture&&(n.aoMap=this.aoMap.toJSON(t).uuid,n.aoMapIntensity=this.aoMapIntensity),this.bumpMap&&this.bumpMap.isTexture&&(n.bumpMap=this.bumpMap.toJSON(t).uuid,n.bumpScale=this.bumpScale),this.normalMap&&this.normalMap.isTexture&&(n.normalMap=this.normalMap.toJSON(t).uuid,n.normalMapType=this.normalMapType,n.normalScale=this.normalScale.toArray()),this.displacementMap&&this.displacementMap.isTexture&&(n.displacementMap=this.displacementMap.toJSON(t).uuid,n.displacementScale=this.displacementScale,n.displacementBias=this.displacementBias),this.roughnessMap&&this.roughnessMap.isTexture&&(n.roughnessMap=this.roughnessMap.toJSON(t).uuid),this.metalnessMap&&this.metalnessMap.isTexture&&(n.metalnessMap=this.metalnessMap.toJSON(t).uuid),this.emissiveMap&&this.emissiveMap.isTexture&&(n.emissiveMap=this.emissiveMap.toJSON(t).uuid),this.specularMap&&this.specularMap.isTexture&&(n.specularMap=this.specularMap.toJSON(t).uuid),this.specularIntensityMap&&this.specularIntensityMap.isTexture&&(n.specularIntensityMap=this.specularIntensityMap.toJSON(t).uuid),this.specularColorMap&&this.specularColorMap.isTexture&&(n.specularColorMap=this.specularColorMap.toJSON(t).uuid),this.envMap&&this.envMap.isTexture&&(n.envMap=this.envMap.toJSON(t).uuid,this.combine!==void 0&&(n.combine=this.combine)),this.envMapRotation!==void 0&&(n.envMapRotation=this.envMapRotation.toArray()),this.envMapIntensity!==void 0&&(n.envMapIntensity=this.envMapIntensity),this.reflectivity!==void 0&&(n.reflectivity=this.reflectivity),this.refractionRatio!==void 0&&(n.refractionRatio=this.refractionRatio),this.gradientMap&&this.gradientMap.isTexture&&(n.gradientMap=this.gradientMap.toJSON(t).uuid),this.transmission!==void 0&&(n.transmission=this.transmission),this.transmissionMap&&this.transmissionMap.isTexture&&(n.transmissionMap=this.transmissionMap.toJSON(t).uuid),this.thickness!==void 0&&(n.thickness=this.thickness),this.thicknessMap&&this.thicknessMap.isTexture&&(n.thicknessMap=this.thicknessMap.toJSON(t).uuid),this.attenuationDistance!==void 0&&(n.attenuationDistance=this.attenuationDistance),this.attenuationColor!==void 0&&(n.attenuationColor=this.attenuationColor.getHex()),this.size!==void 0&&(n.size=this.size),this.sizeAttenuation!==void 0&&(n.sizeAttenuation=this.sizeAttenuation),Array.isArray(this.clippingPlanes)&&this.clippingPlanes.length>0&&(n.clippingPlanes=this.clippingPlanes.map(r=>r.toJSON())),this.rotation!==void 0&&(n.rotation=this.rotation),this.depthPacking!==void 0&&(n.depthPacking=this.depthPacking),this.linewidth!==void 0&&(n.linewidth=this.linewidth),this.linecap!==void 0&&(n.linecap=this.linecap),this.linejoin!==void 0&&(n.linejoin=this.linejoin),this.dashSize!==void 0&&(n.dashSize=this.dashSize),this.gapSize!==void 0&&(n.gapSize=this.gapSize),this.scale!==void 0&&(n.scale=this.scale),this.wireframe!==void 0&&(n.wireframe=this.wireframe),this.wireframeLinewidth!==void 0&&(n.wireframeLinewidth=this.wireframeLinewidth),this.wireframeLinecap!==void 0&&(n.wireframeLinecap=this.wireframeLinecap),this.wireframeLinejoin!==void 0&&(n.wireframeLinejoin=this.wireframeLinejoin),this.flatShading!==void 0&&(n.flatShading=this.flatShading),this.fog!==void 0&&(n.fog=this.fog),Object.keys(this.userData).length>0&&(n.userData=this.userData);function s(r){let o=[];for(let a in r){let l=r[a];delete l.metadata,o.push(l)}return o}if(e){let r=s(t.textures),o=s(t.images);r.length>0&&(n.textures=r),o.length>0&&(n.images=o)}return n}fromJSON(t,e){if(t.uuid!==void 0&&(this.uuid=t.uuid),t.name!==void 0&&(this.name=t.name),t.color!==void 0&&this.color!==void 0&&this.color.setHex(t.color),t.roughness!==void 0&&(this.roughness=t.roughness),t.metalness!==void 0&&(this.metalness=t.metalness),t.sheen!==void 0&&(this.sheen=t.sheen),t.sheenColor!==void 0&&(this.sheenColor=new Xt().setHex(t.sheenColor)),t.sheenRoughness!==void 0&&(this.sheenRoughness=t.sheenRoughness),t.emissive!==void 0&&this.emissive!==void 0&&this.emissive.setHex(t.emissive),t.specular!==void 0&&this.specular!==void 0&&this.specular.setHex(t.specular),t.specularIntensity!==void 0&&(this.specularIntensity=t.specularIntensity),t.specularColor!==void 0&&this.specularColor!==void 0&&this.specularColor.setHex(t.specularColor),t.shininess!==void 0&&(this.shininess=t.shininess),t.clearcoat!==void 0&&(this.clearcoat=t.clearcoat),t.clearcoatRoughness!==void 0&&(this.clearcoatRoughness=t.clearcoatRoughness),t.dispersion!==void 0&&(this.dispersion=t.dispersion),t.retroreflectivity!==void 0&&(this.retroreflectivity=t.retroreflectivity),t.iridescence!==void 0&&(this.iridescence=t.iridescence),t.iridescenceIOR!==void 0&&(this.iridescenceIOR=t.iridescenceIOR),t.iridescenceThicknessRange!==void 0&&(this.iridescenceThicknessRange=t.iridescenceThicknessRange),t.transmission!==void 0&&(this.transmission=t.transmission),t.thickness!==void 0&&(this.thickness=t.thickness),t.attenuationDistance!==void 0&&(this.attenuationDistance=t.attenuationDistance),t.attenuationColor!==void 0&&this.attenuationColor!==void 0&&this.attenuationColor.setHex(t.attenuationColor),t.anisotropy!==void 0&&(this.anisotropy=t.anisotropy),t.anisotropyRotation!==void 0&&(this.anisotropyRotation=t.anisotropyRotation),t.fog!==void 0&&(this.fog=t.fog),t.flatShading!==void 0&&(this.flatShading=t.flatShading),t.blending!==void 0&&(this.blending=t.blending),t.combine!==void 0&&(this.combine=t.combine),t.side!==void 0&&(this.side=t.side),t.shadowSide!==void 0&&(this.shadowSide=t.shadowSide),t.opacity!==void 0&&(this.opacity=t.opacity),t.transparent!==void 0&&(this.transparent=t.transparent),t.alphaTest!==void 0&&(this.alphaTest=t.alphaTest),t.alphaHash!==void 0&&(this.alphaHash=t.alphaHash),t.depthFunc!==void 0&&(this.depthFunc=t.depthFunc),t.depthTest!==void 0&&(this.depthTest=t.depthTest),t.depthWrite!==void 0&&(this.depthWrite=t.depthWrite),t.colorWrite!==void 0&&(this.colorWrite=t.colorWrite),t.clippingPlanes!==void 0&&(this.clippingPlanes=t.clippingPlanes.map(n=>new on().fromJSON(n))),t.clipIntersection!==void 0&&(this.clipIntersection=t.clipIntersection),t.clipShadows!==void 0&&(this.clipShadows=t.clipShadows),t.depthPacking!==void 0&&(this.depthPacking=t.depthPacking),t.blendSrc!==void 0&&(this.blendSrc=t.blendSrc),t.blendDst!==void 0&&(this.blendDst=t.blendDst),t.blendEquation!==void 0&&(this.blendEquation=t.blendEquation),t.blendSrcAlpha!==void 0&&(this.blendSrcAlpha=t.blendSrcAlpha),t.blendDstAlpha!==void 0&&(this.blendDstAlpha=t.blendDstAlpha),t.blendEquationAlpha!==void 0&&(this.blendEquationAlpha=t.blendEquationAlpha),t.blendColor!==void 0&&this.blendColor!==void 0&&this.blendColor.setHex(t.blendColor),t.blendAlpha!==void 0&&(this.blendAlpha=t.blendAlpha),t.stencilWriteMask!==void 0&&(this.stencilWriteMask=t.stencilWriteMask),t.stencilFunc!==void 0&&(this.stencilFunc=t.stencilFunc),t.stencilRef!==void 0&&(this.stencilRef=t.stencilRef),t.stencilFuncMask!==void 0&&(this.stencilFuncMask=t.stencilFuncMask),t.stencilFail!==void 0&&(this.stencilFail=t.stencilFail),t.stencilZFail!==void 0&&(this.stencilZFail=t.stencilZFail),t.stencilZPass!==void 0&&(this.stencilZPass=t.stencilZPass),t.stencilWrite!==void 0&&(this.stencilWrite=t.stencilWrite),t.wireframe!==void 0&&(this.wireframe=t.wireframe),t.wireframeLinewidth!==void 0&&(this.wireframeLinewidth=t.wireframeLinewidth),t.wireframeLinecap!==void 0&&(this.wireframeLinecap=t.wireframeLinecap),t.wireframeLinejoin!==void 0&&(this.wireframeLinejoin=t.wireframeLinejoin),t.rotation!==void 0&&(this.rotation=t.rotation),t.linewidth!==void 0&&(this.linewidth=t.linewidth),t.linecap!==void 0&&(this.linecap=t.linecap),t.linejoin!==void 0&&(this.linejoin=t.linejoin),t.dashSize!==void 0&&(this.dashSize=t.dashSize),t.gapSize!==void 0&&(this.gapSize=t.gapSize),t.scale!==void 0&&(this.scale=t.scale),t.polygonOffset!==void 0&&(this.polygonOffset=t.polygonOffset),t.polygonOffsetFactor!==void 0&&(this.polygonOffsetFactor=t.polygonOffsetFactor),t.polygonOffsetUnits!==void 0&&(this.polygonOffsetUnits=t.polygonOffsetUnits),t.dithering!==void 0&&(this.dithering=t.dithering),t.alphaToCoverage!==void 0&&(this.alphaToCoverage=t.alphaToCoverage),t.premultipliedAlpha!==void 0&&(this.premultipliedAlpha=t.premultipliedAlpha),t.forceSinglePass!==void 0&&(this.forceSinglePass=t.forceSinglePass),t.allowOverride!==void 0&&(this.allowOverride=t.allowOverride),t.visible!==void 0&&(this.visible=t.visible),t.toneMapped!==void 0&&(this.toneMapped=t.toneMapped),t.userData!==void 0&&(this.userData=t.userData),t.vertexColors!==void 0&&(typeof t.vertexColors=="number"?this.vertexColors=t.vertexColors>0:this.vertexColors=t.vertexColors),t.size!==void 0&&(this.size=t.size),t.sizeAttenuation!==void 0&&(this.sizeAttenuation=t.sizeAttenuation),t.map!==void 0&&(this.map=e[t.map]||null),t.matcap!==void 0&&(this.matcap=e[t.matcap]||null),t.alphaMap!==void 0&&(this.alphaMap=e[t.alphaMap]||null),t.bumpMap!==void 0&&(this.bumpMap=e[t.bumpMap]||null),t.bumpScale!==void 0&&(this.bumpScale=t.bumpScale),t.normalMap!==void 0&&(this.normalMap=e[t.normalMap]||null),t.normalMapType!==void 0&&(this.normalMapType=t.normalMapType),t.normalScale!==void 0){let n=t.normalScale;Array.isArray(n)===!1&&(n=[n,n]),this.normalScale=new at().fromArray(n)}return t.displacementMap!==void 0&&(this.displacementMap=e[t.displacementMap]||null),t.displacementScale!==void 0&&(this.displacementScale=t.displacementScale),t.displacementBias!==void 0&&(this.displacementBias=t.displacementBias),t.roughnessMap!==void 0&&(this.roughnessMap=e[t.roughnessMap]||null),t.metalnessMap!==void 0&&(this.metalnessMap=e[t.metalnessMap]||null),t.emissiveMap!==void 0&&(this.emissiveMap=e[t.emissiveMap]||null),t.emissiveIntensity!==void 0&&(this.emissiveIntensity=t.emissiveIntensity),t.specularMap!==void 0&&(this.specularMap=e[t.specularMap]||null),t.specularIntensityMap!==void 0&&(this.specularIntensityMap=e[t.specularIntensityMap]||null),t.specularColorMap!==void 0&&(this.specularColorMap=e[t.specularColorMap]||null),t.envMap!==void 0&&(this.envMap=e[t.envMap]||null),t.envMapRotation!==void 0&&this.envMapRotation.fromArray(t.envMapRotation),t.envMapIntensity!==void 0&&(this.envMapIntensity=t.envMapIntensity),t.reflectivity!==void 0&&(this.reflectivity=t.reflectivity),t.refractionRatio!==void 0&&(this.refractionRatio=t.refractionRatio),t.lightMap!==void 0&&(this.lightMap=e[t.lightMap]||null),t.lightMapIntensity!==void 0&&(this.lightMapIntensity=t.lightMapIntensity),t.aoMap!==void 0&&(this.aoMap=e[t.aoMap]||null),t.aoMapIntensity!==void 0&&(this.aoMapIntensity=t.aoMapIntensity),t.gradientMap!==void 0&&(this.gradientMap=e[t.gradientMap]||null),t.clearcoatMap!==void 0&&(this.clearcoatMap=e[t.clearcoatMap]||null),t.clearcoatRoughnessMap!==void 0&&(this.clearcoatRoughnessMap=e[t.clearcoatRoughnessMap]||null),t.clearcoatNormalMap!==void 0&&(this.clearcoatNormalMap=e[t.clearcoatNormalMap]||null),t.clearcoatNormalScale!==void 0&&(this.clearcoatNormalScale=new at().fromArray(t.clearcoatNormalScale)),t.iridescenceMap!==void 0&&(this.iridescenceMap=e[t.iridescenceMap]||null),t.iridescenceThicknessMap!==void 0&&(this.iridescenceThicknessMap=e[t.iridescenceThicknessMap]||null),t.transmissionMap!==void 0&&(this.transmissionMap=e[t.transmissionMap]||null),t.thicknessMap!==void 0&&(this.thicknessMap=e[t.thicknessMap]||null),t.anisotropyMap!==void 0&&(this.anisotropyMap=e[t.anisotropyMap]||null),t.sheenColorMap!==void 0&&(this.sheenColorMap=e[t.sheenColorMap]||null),t.sheenRoughnessMap!==void 0&&(this.sheenRoughnessMap=e[t.sheenRoughnessMap]||null),this}clone(){return new this.constructor().copy(this)}copy(t){this.name=t.name,this.blending=t.blending,this.side=t.side,this.vertexColors=t.vertexColors,this.opacity=t.opacity,this.transparent=t.transparent,this.blendSrc=t.blendSrc,this.blendDst=t.blendDst,this.blendEquation=t.blendEquation,this.blendSrcAlpha=t.blendSrcAlpha,this.blendDstAlpha=t.blendDstAlpha,this.blendEquationAlpha=t.blendEquationAlpha,this.blendColor.copy(t.blendColor),this.blendAlpha=t.blendAlpha,this.depthFunc=t.depthFunc,this.depthTest=t.depthTest,this.depthWrite=t.depthWrite,this.stencilWriteMask=t.stencilWriteMask,this.stencilFunc=t.stencilFunc,this.stencilRef=t.stencilRef,this.stencilFuncMask=t.stencilFuncMask,this.stencilFail=t.stencilFail,this.stencilZFail=t.stencilZFail,this.stencilZPass=t.stencilZPass,this.stencilWrite=t.stencilWrite;let e=t.clippingPlanes,n=null;if(e!==null){let s=e.length;n=new Array(s);for(let r=0;r!==s;++r)n[r]=e[r].clone()}return this.clippingPlanes=n,this.clipIntersection=t.clipIntersection,this.clipShadows=t.clipShadows,this.shadowSide=t.shadowSide,this.colorWrite=t.colorWrite,this.precision=t.precision,this.polygonOffset=t.polygonOffset,this.polygonOffsetFactor=t.polygonOffsetFactor,this.polygonOffsetUnits=t.polygonOffsetUnits,this.dithering=t.dithering,this.alphaTest=t.alphaTest,this.alphaHash=t.alphaHash,this.alphaToCoverage=t.alphaToCoverage,this.premultipliedAlpha=t.premultipliedAlpha,this.forceSinglePass=t.forceSinglePass,this.allowOverride=t.allowOverride,this.visible=t.visible,this.toneMapped=t.toneMapped,this.userData=JSON.parse(JSON.stringify(t.userData)),this}dispose(){this.dispatchEvent({type:"dispose"})}set needsUpdate(t){t===!0&&this.version++}},Fi=class extends On{constructor(t){super(),this.isSpriteMaterial=!0,this.type="SpriteMaterial",this.color=new Xt(16777215),this.map=null,this.alphaMap=null,this.rotation=0,this.sizeAttenuation=!0,this.transparent=!0,this.fog=!0,this.setValues(t)}copy(t){return super.copy(t),this.color.copy(t.color),this.map=t.map,this.alphaMap=t.alphaMap,this.rotation=t.rotation,this.sizeAttenuation=t.sizeAttenuation,this.fog=t.fog,this}},ss,sr=new I,rs=new I,os=new I,as=new at,rr=new at,ih=new re,bo=new I,or=new I,Mo=new I,eu=new at,nc=new at,nu=new at,ws=class extends Ue{constructor(t=new Fi){if(super(),this.isSprite=!0,this.type="Sprite",ss===void 0){ss=new fe;let e=new Float32Array([-.5,-.5,0,0,0,.5,-.5,0,1,0,.5,.5,0,1,1,-.5,.5,0,0,1]),n=new Ss(e,5);ss.setIndex([0,1,2,0,2,3]),ss.setAttribute("position",new tn(n,3,0,!1)),ss.setAttribute("uv",new tn(n,2,3,!1))}this.geometry=ss,this.material=t,this.center=new at(.5,.5),this.count=1}intersectsFrustum(t){return t.intersectsSprite(this)}raycast(t,e){t.camera===null&&$t('Sprite: "Raycaster.camera" needs to be set in order to raycast against sprites.'),rs.setFromMatrixScale(this.matrixWorld),ih.copy(t.camera.matrixWorld),this.modelViewMatrix.multiplyMatrices(t.camera.matrixWorldInverse,this.matrixWorld),os.setFromMatrixPosition(this.modelViewMatrix),t.camera.isPerspectiveCamera&&this.material.sizeAttenuation===!1&&rs.multiplyScalar(-os.z);let n=this.material.rotation,s,r;n!==0&&(r=Math.cos(n),s=Math.sin(n));let o=this.center;So(bo.set(-.5,-.5,0),os,o,rs,s,r),So(or.set(.5,-.5,0),os,o,rs,s,r),So(Mo.set(.5,.5,0),os,o,rs,s,r),eu.set(0,0),nc.set(1,0),nu.set(1,1);let a=t.ray.intersectTriangle(bo,or,Mo,!1,sr);if(a===null&&(So(or.set(-.5,.5,0),os,o,rs,s,r),nc.set(0,1),a=t.ray.intersectTriangle(bo,Mo,or,!1,sr),a===null))return;let l=t.ray.origin.distanceTo(sr);l<t.near||l>t.far||e.push({distance:l,point:sr.clone(),uv:hn.getInterpolation(sr,bo,or,Mo,eu,nc,nu,new at),face:null,object:this})}copy(t,e){return super.copy(t,e),t.center!==void 0&&this.center.copy(t.center),this.material=t.material,this}};function So(i,t,e,n,s,r){as.subVectors(i,e).addScalar(.5).multiply(n),s!==void 0?(rr.x=r*as.x-s*as.y,rr.y=s*as.x+r*as.y):rr.copy(as),i.copy(t),i.x+=rr.x,i.y+=rr.y,i.applyMatrix4(ih)}var wo=new I,iu=new I,_r=class extends Ue{constructor(){super(),this.isLOD=!0,this._currentLevel=0,this.type="LOD",Object.defineProperties(this,{levels:{enumerable:!0,value:[]}}),this.autoUpdate=!0}copy(t){super.copy(t,!1);let e=t.levels;for(let n=0,s=e.length;n<s;n++){let r=e[n];this.addLevel(r.object.clone(),r.distance,r.hysteresis)}return this.autoUpdate=t.autoUpdate,this}addLevel(t,e=0,n=0){e=Math.abs(e);let s=this.levels,r;for(r=0;r<s.length&&!(e<s[r].distance);r++);return s.splice(r,0,{distance:e,hysteresis:n,object:t}),this.add(t),this}removeLevel(t){let e=this.levels;for(let n=0;n<e.length;n++)if(e[n].distance===t){let s=e.splice(n,1);return this.remove(s[0].object),!0}return!1}getCurrentLevel(){return this._currentLevel}getObjectForDistance(t){let e=this.levels;if(e.length>0){let n,s;for(n=1,s=e.length;n<s;n++){let r=e[n].distance;if(e[n].object.visible&&(r-=r*e[n].hysteresis),t<r)break}return e[n-1].object}return null}raycast(t,e){if(this.levels.length>0){wo.setFromMatrixPosition(this.matrixWorld);let s=t.ray.origin.distanceTo(wo);this.getObjectForDistance(s).raycast(t,e)}}update(t){let e=this.levels;if(e.length>1){wo.setFromMatrixPosition(t.matrixWorld),iu.setFromMatrixPosition(this.matrixWorld);let n=wo.distanceTo(iu)/t.zoom;e[0].object.visible=!0;let s,r;for(s=1,r=e.length;s<r;s++){let o=e[s].distance;if(e[s].object.visible&&(o-=o*e[s].hysteresis),n>=o)e[s-1].object.visible=!1,e[s].object.visible=!0;else break}for(this._currentLevel=s-1;s<r;s++)e[s].object.visible=!1}}toJSON(t){let e=super.toJSON(t);e.object.autoUpdate=this.autoUpdate,e.object.levels=[];let n=this.levels;for(let s=0,r=n.length;s<r;s++){let o=n[s];e.object.levels.push({object:o.object.uuid,distance:o.distance,hysteresis:o.hysteresis})}return e}},ti=new I,ic=new I,Eo=new I,To=new I,sa=class{constructor(t=new I,e=new I(0,0,-1)){this.origin=t,this.direction=e}set(t,e){return this.origin.copy(t),this.direction.copy(e),this}copy(t){return this.origin.copy(t.origin),this.direction.copy(t.direction),this}at(t,e){return e.copy(this.origin).addScaledVector(this.direction,t)}lookAt(t){return this.direction.copy(t).sub(this.origin).normalize(),this}recast(t){return this.origin.copy(this.at(t,ti)),this}closestPointToPoint(t,e){e.subVectors(t,this.origin);let n=e.dot(this.direction);return n<0?e.copy(this.origin):e.copy(this.origin).addScaledVector(this.direction,n)}distanceToPoint(t){return Math.sqrt(this.distanceSqToPoint(t))}distanceSqToPoint(t){let e=ti.subVectors(t,this.origin).dot(this.direction);return e<0?this.origin.distanceToSquared(t):(ti.copy(this.origin).addScaledVector(this.direction,e),ti.distanceToSquared(t))}distanceSqToSegment(t,e,n,s){ic.copy(t).add(e).multiplyScalar(.5),Eo.copy(e).sub(t).normalize(),To.copy(this.origin).sub(ic);let r=t.distanceTo(e)*.5,o=-this.direction.dot(Eo),a=To.dot(this.direction),l=-To.dot(Eo),c=To.lengthSq(),d=Math.abs(1-o*o),h,u,f,m;if(d>0)if(h=o*l-a,u=o*a-l,m=r*d,h>=0)if(u>=-m)if(u<=m){let y=1/d;h*=y,u*=y,f=h*(h+o*u+2*a)+u*(o*h+u+2*l)+c}else u=r,h=Math.max(0,-(o*u+a)),f=-h*h+u*(u+2*l)+c;else u=-r,h=Math.max(0,-(o*u+a)),f=-h*h+u*(u+2*l)+c;else u<=-m?(h=Math.max(0,-(-o*r+a)),u=h>0?-r:Math.min(Math.max(-r,-l),r),f=-h*h+u*(u+2*l)+c):u<=m?(h=0,u=Math.min(Math.max(-r,-l),r),f=u*(u+2*l)+c):(h=Math.max(0,-(o*r+a)),u=h>0?r:Math.min(Math.max(-r,-l),r),f=-h*h+u*(u+2*l)+c);else u=o>0?-r:r,h=Math.max(0,-(o*u+a)),f=-h*h+u*(u+2*l)+c;return n&&n.copy(this.origin).addScaledVector(this.direction,h),s&&s.copy(ic).addScaledVector(Eo,u),f}intersectSphere(t,e){if(t.radius<0)return null;ti.subVectors(t.center,this.origin);let n=ti.dot(this.direction),s=ti.dot(ti)-n*n,r=t.radius*t.radius;if(s>r)return null;let o=Math.sqrt(r-s),a=n-o,l=n+o;return l<0?null:a<0?this.at(l,e):this.at(a,e)}intersectsSphere(t){return t.radius<0?!1:this.distanceSqToPoint(t.center)<=t.radius*t.radius}distanceToPlane(t){let e=t.normal.dot(this.direction);if(e===0)return t.distanceToPoint(this.origin)===0?0:null;let n=-(this.origin.dot(t.normal)+t.constant)/e;return n>=0?n:null}intersectPlane(t,e){let n=this.distanceToPlane(t);return n===null?null:this.at(n,e)}intersectsPlane(t){let e=t.distanceToPoint(this.origin);return e===0||t.normal.dot(this.direction)*e<0}intersectBox(t,e){let n,s,r,o,a,l,c=1/this.direction.x,d=1/this.direction.y,h=1/this.direction.z,u=this.origin;return c>=0?(n=(t.min.x-u.x)*c,s=(t.max.x-u.x)*c):(n=(t.max.x-u.x)*c,s=(t.min.x-u.x)*c),d>=0?(r=(t.min.y-u.y)*d,o=(t.max.y-u.y)*d):(r=(t.max.y-u.y)*d,o=(t.min.y-u.y)*d),n>o||r>s||((r>n||isNaN(n))&&(n=r),(o<s||isNaN(s))&&(s=o),h>=0?(a=(t.min.z-u.z)*h,l=(t.max.z-u.z)*h):(a=(t.max.z-u.z)*h,l=(t.min.z-u.z)*h),n>l||a>s)||((a>n||n!==n)&&(n=a),(l<s||s!==s)&&(s=l),s<0)?null:this.at(n>=0?n:s,e)}intersectsBox(t){return this.intersectBox(t,ti)!==null}intersectTriangle(t,e,n,s,r){let o=this.origin,a=this.direction,l=a.x,c=a.y,d=a.z,h=t.x-o.x,u=t.y-o.y,f=t.z-o.z,m=e.x-o.x,y=e.y-o.y,g=e.z-o.z,p=n.x-o.x,M=n.y-o.y,E=n.z-o.z,x=Math.abs(l),_=Math.abs(c),S=Math.abs(d),A,b,T,C,N,F,z,L,V,$,J,rt;if(x>=_&&x>=S?(T=l,F=h,V=m,rt=p,l>=0?(A=c,b=d,C=u,N=f,z=y,L=g,$=M,J=E):(A=d,b=c,C=f,N=u,z=g,L=y,$=E,J=M)):_>=S?(T=c,F=u,V=y,rt=M,c>=0?(A=d,b=l,C=f,N=h,z=g,L=m,$=E,J=p):(A=l,b=d,C=h,N=f,z=m,L=g,$=p,J=E)):(T=d,F=f,V=g,rt=E,d>=0?(A=l,b=c,C=h,N=u,z=m,L=y,$=p,J=M):(A=c,b=l,C=u,N=h,z=y,L=m,$=M,J=p)),T===0)return null;let k=A/T,Z=b/T,U=1/T,st=C-k*F,ot=N-Z*F,lt=z-k*V,It=L-Z*V,bt=$-k*rt,q=J-Z*rt,Y=bt*It-q*lt,ct=st*q-ot*bt,mt=lt*ot-It*st;if(s){if(Y<0||ct<0||mt<0)return null}else if((Y<0||ct<0||mt<0)&&(Y>0||ct>0||mt>0))return null;let et=Y+ct+mt;if(et===0)return null;let _t=U*(Y*F+ct*V+mt*rt);return(et>0?_t<0:_t>0)?null:this.at(_t/et,r)}applyMatrix4(t){return this.origin.applyMatrix4(t),this.direction.transformDirection(t),this}equals(t){return t.origin.equals(this.origin)&&t.direction.equals(this.direction)}clone(){return new this.constructor().copy(this)}},Fe=class extends On{constructor(t){super(),this.isMeshBasicMaterial=!0,this.type="MeshBasicMaterial",this.color=new Xt(16777215),this.map=null,this.lightMap=null,this.lightMapIntensity=1,this.aoMap=null,this.aoMapIntensity=1,this.specularMap=null,this.alphaMap=null,this.envMap=null,this.envMapRotation=new Fn,this.combine=Aa,this.reflectivity=1,this.refractionRatio=.98,this.wireframe=!1,this.wireframeLinewidth=1,this.wireframeLinecap="round",this.wireframeLinejoin="round",this.fog=!0,this.setValues(t)}copy(t){return super.copy(t),this.color.copy(t.color),this.map=t.map,this.lightMap=t.lightMap,this.lightMapIntensity=t.lightMapIntensity,this.aoMap=t.aoMap,this.aoMapIntensity=t.aoMapIntensity,this.specularMap=t.specularMap,this.alphaMap=t.alphaMap,this.envMap=t.envMap,this.envMapRotation.copy(t.envMapRotation),this.combine=t.combine,this.reflectivity=t.reflectivity,this.refractionRatio=t.refractionRatio,this.wireframe=t.wireframe,this.wireframeLinewidth=t.wireframeLinewidth,this.wireframeLinecap=t.wireframeLinecap,this.wireframeLinejoin=t.wireframeLinejoin,this.fog=t.fog,this}},su=new re,Li=new sa,Ao=new Bn,ru=new I,Ro=new I,Co=new I,Io=new I,sc=new I,Po=new I,ou=new I,Lo=new I,se=class extends Ue{constructor(t=new fe,e=new Fe){super(),this.isMesh=!0,this.type="Mesh",this.geometry=t,this.material=e,this.morphTargetDictionary=void 0,this.morphTargetInfluences=void 0,this.count=1,this.updateMorphTargets()}copy(t,e){return super.copy(t,e),t.morphTargetInfluences!==void 0&&(this.morphTargetInfluences=t.morphTargetInfluences.slice()),t.morphTargetDictionary!==void 0&&(this.morphTargetDictionary=Object.assign({},t.morphTargetDictionary)),this.material=Array.isArray(t.material)?t.material.slice():t.material,this.geometry=t.geometry,this}updateMorphTargets(){let e=this.geometry.morphAttributes,n=Object.keys(e);if(n.length>0){let s=e[n[0]];if(s!==void 0){this.morphTargetInfluences=[],this.morphTargetDictionary={};for(let r=0,o=s.length;r<o;r++){let a=s[r].name||String(r);this.morphTargetInfluences.push(0),this.morphTargetDictionary[a]=r}}}}getVertexPosition(t,e){let n=this.geometry,s=n.attributes.position,r=n.morphAttributes.position,o=n.morphTargetsRelative;e.fromBufferAttribute(s,t);let a=this.morphTargetInfluences;if(r&&a){Po.set(0,0,0);for(let l=0,c=r.length;l<c;l++){let d=a[l],h=r[l];d!==0&&(sc.fromBufferAttribute(h,t),o?Po.addScaledVector(sc,d):Po.addScaledVector(sc.sub(e),d))}e.add(Po)}return e}intersectsFrustum(t){return t.intersectsObject(this)}raycast(t,e){let n=this.geometry,s=this.material,r=this.matrixWorld;s!==void 0&&(n.boundingSphere===null&&n.computeBoundingSphere(),Ao.copy(n.boundingSphere),Ao.applyMatrix4(r),Li.copy(t.ray).recast(t.near),!(Ao.containsPoint(Li.origin)===!1&&(Li.intersectSphere(Ao,ru)===null||Li.origin.distanceToSquared(ru)>(t.far-t.near)**2))&&(su.copy(r).invert(),Li.copy(t.ray).applyMatrix4(su),!(n.boundingBox!==null&&Li.intersectsBox(n.boundingBox)===!1)&&this._computeIntersections(t,e,Li)))}_computeIntersections(t,e,n){let s,r=this.geometry,o=this.material,a=r.index,l=r.attributes.position,c=r.attributes.uv,d=r.attributes.uv1,h=r.attributes.normal,u=r.groups,f=r.drawRange;if(a!==null)if(Array.isArray(o))for(let m=0,y=u.length;m<y;m++){let g=u[m],p=o[g.materialIndex],M=Math.max(g.start,f.start),E=Math.min(a.count,Math.min(g.start+g.count,f.start+f.count));for(let x=M,_=E;x<_;x+=3){let S=a.getX(x),A=a.getX(x+1),b=a.getX(x+2);s=Do(this,p,t,n,c,d,h,S,A,b),s&&(s.faceIndex=Math.floor(x/3),s.face.materialIndex=g.materialIndex,e.push(s))}}else{let m=Math.max(0,f.start),y=Math.min(a.count,f.start+f.count);for(let g=m,p=y;g<p;g+=3){let M=a.getX(g),E=a.getX(g+1),x=a.getX(g+2);s=Do(this,o,t,n,c,d,h,M,E,x),s&&(s.faceIndex=Math.floor(g/3),e.push(s))}}else if(l!==void 0)if(Array.isArray(o))for(let m=0,y=u.length;m<y;m++){let g=u[m],p=o[g.materialIndex],M=Math.max(g.start,f.start),E=Math.min(l.count,Math.min(g.start+g.count,f.start+f.count));for(let x=M,_=E;x<_;x+=3){let S=x,A=x+1,b=x+2;s=Do(this,p,t,n,c,d,h,S,A,b),s&&(s.faceIndex=Math.floor(x/3),s.face.materialIndex=g.materialIndex,e.push(s))}}else{let m=Math.max(0,f.start),y=Math.min(l.count,f.start+f.count);for(let g=m,p=y;g<p;g+=3){let M=g,E=g+1,x=g+2;s=Do(this,o,t,n,c,d,h,M,E,x),s&&(s.faceIndex=Math.floor(g/3),e.push(s))}}}};function Tf(i,t,e,n,s,r,o,a){let l;if(t.side===je?l=n.intersectTriangle(o,r,s,!0,a):l=n.intersectTriangle(s,r,o,t.side===bi,a),l===null)return null;Lo.copy(a),Lo.applyMatrix4(i.matrixWorld);let c=e.ray.origin.distanceTo(Lo);return c<e.near||c>e.far?null:{distance:c,point:Lo.clone(),object:i}}function Do(i,t,e,n,s,r,o,a,l,c){i.getVertexPosition(a,Ro),i.getVertexPosition(l,Co),i.getVertexPosition(c,Io);let d=Tf(i,t,e,n,Ro,Co,Io,ou);if(d){let h=new I;hn.getBarycoord(ou,Ro,Co,Io,h),s&&(d.uv=hn.getInterpolatedAttribute(s,a,l,c,h,new at)),r&&(d.uv1=hn.getInterpolatedAttribute(r,a,l,c,h,new at)),o&&(d.normal=hn.getInterpolatedAttribute(o,a,l,c,h,new I),d.normal.dot(n.direction)>0&&d.normal.multiplyScalar(-1));let u={a,b:l,c,normal:new I,materialIndex:0};hn.getNormal(Ro,Co,Io,u.normal),d.face=u,d.barycoord=h}return d}var ra=class extends We{constructor(t=null,e=1,n=1,s,r,o,a,l,c=De,d=De,h,u){super(null,o,a,l,c,d,s,r,h,u),this.isDataTexture=!0,this.image={data:t,width:e,height:n},this.generateMipmaps=!1,this.flipY=!1,this.unpackAlignment=1}};var Di=new Bn,Af=new at(.5,.5),Uo=new I,Es=class{constructor(t=new on,e=new on,n=new on,s=new on,r=new on,o=new on){this.planes=[t,e,n,s,r,o]}set(t,e,n,s,r,o){let a=this.planes;return a[0].copy(t),a[1].copy(e),a[2].copy(n),a[3].copy(s),a[4].copy(r),a[5].copy(o),this}copy(t){let e=this.planes;for(let n=0;n<6;n++)e[n].copy(t.planes[n]);return this}setFromProjectionMatrix(t,e=vn,n=!1){let s=this.planes,r=t.elements,o=r[0],a=r[1],l=r[2],c=r[3],d=r[4],h=r[5],u=r[6],f=r[7],m=r[8],y=r[9],g=r[10],p=r[11],M=r[12],E=r[13],x=r[14],_=r[15];if(s[0].setComponents(c-o,f-d,p-m,_-M).normalize(),s[1].setComponents(c+o,f+d,p+m,_+M).normalize(),s[2].setComponents(c+a,f+h,p+y,_+E).normalize(),s[3].setComponents(c-a,f-h,p-y,_-E).normalize(),n)s[4].setComponents(l,u,g,x).normalize(),s[5].setComponents(c-l,f-u,p-g,_-x).normalize();else if(s[4].setComponents(c-l,f-u,p-g,_-x).normalize(),e===vn)s[5].setComponents(c+l,f+u,p+g,_+x).normalize();else if(e===xs)s[5].setComponents(l,u,g,x).normalize();else throw new Error("THREE.Frustum.setFromProjectionMatrix(): Invalid coordinate system: "+e);return this}intersectsObject(t){if(t.boundingSphere!==void 0)t.boundingSphere===null&&t.computeBoundingSphere(),Di.copy(t.boundingSphere).applyMatrix4(t.matrixWorld);else{let e=t.geometry;e.boundingSphere===null&&e.computeBoundingSphere(),Di.copy(e.boundingSphere).applyMatrix4(t.matrixWorld)}return this.intersectsSphere(Di)}intersectsSprite(t){Di.center.set(0,0,0);let e=Af.distanceTo(t.center);return Di.radius=.7071067811865476+e,Di.applyMatrix4(t.matrixWorld),this.intersectsSphere(Di)}intersectsSphere(t){let e=this.planes,n=t.center,s=-t.radius;for(let r=0;r<6;r++)if(e[r].distanceToPoint(n)<s)return!1;return!0}intersectsBox(t){let e=this.planes;for(let n=0;n<6;n++){let s=e[n];if(Uo.x=s.normal.x>0?t.max.x:t.min.x,Uo.y=s.normal.y>0?t.max.y:t.min.y,Uo.z=s.normal.z>0?t.max.z:t.min.z,s.distanceToPoint(Uo)<0)return!1}return!0}containsPoint(t){let e=this.planes;for(let n=0;n<6;n++)if(e[n].distanceToPoint(t)<0)return!1;return!0}clone(){return new this.constructor().copy(this)}};var vr=class extends We{constructor(t=[],e=Mi,n,s,r,o,a,l,c,d){super(t,e,n,s,r,o,a,l,c,d),this.isCubeTexture=!0,this.flipY=!1}get images(){return this.image}set images(t){this.image=t}},dn=class extends We{constructor(t,e,n,s,r,o,a,l,c){super(t,e,n,s,r,o,a,l,c),this.isCanvasTexture=!0,this.needsUpdate=!0}};var mi=class extends We{constructor(t,e,n=Sn,s,r,o,a=De,l=De,c,d=Dn,h=1){if(d!==Dn&&d!==Si)throw new Error("THREE.DepthTexture: format must be either THREE.DepthFormat or THREE.DepthStencilFormat");let u={width:t,height:e,depth:h};super(u,s,r,o,a,l,d,n,c),this.isDepthTexture=!0,this.flipY=!1,this.generateMipmaps=!1,this.compareFunction=null}copy(t){return super.copy(t),this.source=new bs(Object.assign({},t.image)),this.compareFunction=t.compareFunction,this}toJSON(t){let e=super.toJSON(t);return e.compareFunction=this.compareFunction,e}},oa=class extends mi{constructor(t,e=Sn,n=Mi,s,r,o=De,a=De,l,c=Dn){let d={width:t,height:t,depth:1},h=[d,d,d,d,d,d];super(t,t,e,n,s,r,o,a,l,c),this.image=h,this.isCubeDepthTexture=!0,this.isCubeTexture=!0}get images(){return this.image}set images(t){this.image=t}},br=class extends We{constructor(t=null){super(),this.sourceTexture=t,this.isExternalTexture=!0}copy(t){return super.copy(t),this.sourceTexture=t.sourceTexture,this}},Ts=class i extends fe{constructor(t=1,e=1,n=1,s=1,r=1,o=1){super(),this.type="BoxGeometry",this.parameters={width:t,height:e,depth:n,widthSegments:s,heightSegments:r,depthSegments:o};let a=this;s=Math.floor(s),r=Math.floor(r),o=Math.floor(o);let l=[],c=[],d=[],h=[],u=0,f=0;m("z","y","x",-1,-1,n,e,t,o,r,0),m("z","y","x",1,-1,n,e,-t,o,r,1),m("x","z","y",1,1,t,n,e,s,o,2),m("x","z","y",1,-1,t,n,-e,s,o,3),m("x","y","z",1,-1,t,e,n,s,r,4),m("x","y","z",-1,-1,t,e,-n,s,r,5),this.setIndex(l),this.setAttribute("position",new jt(c,3)),this.setAttribute("normal",new jt(d,3)),this.setAttribute("uv",new jt(h,2));function m(y,g,p,M,E,x,_,S,A,b,T){let C=x/A,N=_/b,F=x/2,z=_/2,L=S/2,V=A+1,$=b+1,J=0,rt=0,k=new I;for(let Z=0;Z<$;Z++){let U=Z*N-z;for(let st=0;st<V;st++){let ot=st*C-F;k[y]=ot*M,k[g]=U*E,k[p]=L,c.push(k.x,k.y,k.z),k[y]=0,k[g]=0,k[p]=S>0?1:-1,d.push(k.x,k.y,k.z),h.push(st/A),h.push(1-Z/b),J+=1}}for(let Z=0;Z<b;Z++)for(let U=0;U<A;U++){let st=u+U+V*Z,ot=u+U+V*(Z+1),lt=u+(U+1)+V*(Z+1),It=u+(U+1)+V*Z;l.push(st,ot,It),l.push(ot,lt,It),rt+=6}a.addGroup(f,rt,T),f+=rt,u+=J}}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}static fromJSON(t){return new i(t.width,t.height,t.depth,t.widthSegments,t.heightSegments,t.depthSegments)}};var Mr=class i extends fe{constructor(t=1,e=32,n=0,s=Math.PI*2){super(),this.type="CircleGeometry",this.parameters={radius:t,segments:e,thetaStart:n,thetaLength:s},e=Math.max(3,e);let r=[],o=[],a=[],l=[],c=new I,d=new at;o.push(0,0,0),a.push(0,0,1),l.push(.5,.5);for(let h=0,u=3;h<=e;h++,u+=3){let f=n+h/e*s;c.x=t*Math.cos(f),c.y=t*Math.sin(f),o.push(c.x,c.y,c.z),a.push(0,0,1),d.x=(o[u]/t+1)/2,d.y=(o[u+1]/t+1)/2,l.push(d.x,d.y)}for(let h=1;h<=e;h++)r.push(h,h+1,0);this.setIndex(r),this.setAttribute("position",new jt(o,3)),this.setAttribute("normal",new jt(a,3)),this.setAttribute("uv",new jt(l,2))}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}static fromJSON(t){return new i(t.radius,t.segments,t.thetaStart,t.thetaLength)}},ni=class i extends fe{constructor(t=1,e=1,n=1,s=32,r=1,o=!1,a=0,l=Math.PI*2){super(),this.type="CylinderGeometry",this.parameters={radiusTop:t,radiusBottom:e,height:n,radialSegments:s,heightSegments:r,openEnded:o,thetaStart:a,thetaLength:l};let c=this;s=Math.floor(s),r=Math.floor(r);let d=[],h=[],u=[],f=[],m=0,y=[],g=n/2,p=0;M(),o===!1&&(t>0&&E(!0),e>0&&E(!1)),this.setIndex(d),this.setAttribute("position",new jt(h,3)),this.setAttribute("normal",new jt(u,3)),this.setAttribute("uv",new jt(f,2));function M(){let x=new I,_=new I,S=0,A=(e-t)/n;for(let b=0;b<=r;b++){let T=[],C=b/r,N=C*(e-t)+t;for(let F=0;F<=s;F++){let z=F/s,L=z*l+a,V=Math.sin(L),$=Math.cos(L);_.x=N*V,_.y=-C*n+g,_.z=N*$,h.push(_.x,_.y,_.z),x.set(V,A,$).normalize(),u.push(x.x,x.y,x.z),f.push(z,1-C),T.push(m++)}y.push(T)}for(let b=0;b<s;b++)for(let T=0;T<r;T++){let C=y[T][b],N=y[T+1][b],F=y[T+1][b+1],z=y[T][b+1];(t>0||T!==0)&&(d.push(C,N,z),S+=3),(e>0||T!==r-1)&&(d.push(N,F,z),S+=3)}c.addGroup(p,S,0),p+=S}function E(x){let _=m,S=new at,A=new I,b=0,T=x===!0?t:e,C=x===!0?1:-1;for(let F=1;F<=s;F++)h.push(0,g*C,0),u.push(0,C,0),f.push(.5,.5),m++;let N=m;for(let F=0;F<=s;F++){let L=F/s*l+a,V=Math.cos(L),$=Math.sin(L);A.x=T*$,A.y=g*C,A.z=T*V,h.push(A.x,A.y,A.z),u.push(0,C,0),S.x=V*.5+.5,S.y=$*.5*C+.5,f.push(S.x,S.y),m++}for(let F=0;F<s;F++){let z=_+F,L=N+F;x===!0?d.push(L,L+1,z):d.push(L+1,L,z),b+=3}c.addGroup(p,b,x===!0?1:2),p+=b}}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}static fromJSON(t){return new i(t.radiusTop,t.radiusBottom,t.height,t.radialSegments,t.heightSegments,t.openEnded,t.thetaStart,t.thetaLength)}},Sr=class i extends ni{constructor(t=1,e=1,n=32,s=1,r=!1,o=0,a=Math.PI*2){super(0,t,e,n,s,r,o,a),this.type="ConeGeometry",this.parameters={radius:t,height:e,radialSegments:n,heightSegments:s,openEnded:r,thetaStart:o,thetaLength:a}}static fromJSON(t){return new i(t.radius,t.height,t.radialSegments,t.heightSegments,t.openEnded,t.thetaStart,t.thetaLength)}};var No=new I,Fo=new I,rc=new I,Bo=new hn,wr=class extends fe{constructor(t=null,e=1){if(super(),this.type="EdgesGeometry",this.parameters={geometry:t,thresholdAngle:e},t!==null){let s=Math.pow(10,4),r=Math.cos(ps*e),o=t.getIndex(),a=t.getAttribute("position"),l=o?o.count:a.count,c=[0,0,0],d=["a","b","c"],h=new Array(3),u={},f=[];for(let m=0;m<l;m+=3){o?(c[0]=o.getX(m),c[1]=o.getX(m+1),c[2]=o.getX(m+2)):(c[0]=m,c[1]=m+1,c[2]=m+2);let{a:y,b:g,c:p}=Bo;if(y.fromBufferAttribute(a,c[0]),g.fromBufferAttribute(a,c[1]),p.fromBufferAttribute(a,c[2]),Bo.getNormal(rc),h[0]=`${Math.round(y.x*s)},${Math.round(y.y*s)},${Math.round(y.z*s)}`,h[1]=`${Math.round(g.x*s)},${Math.round(g.y*s)},${Math.round(g.z*s)}`,h[2]=`${Math.round(p.x*s)},${Math.round(p.y*s)},${Math.round(p.z*s)}`,!(h[0]===h[1]||h[1]===h[2]||h[2]===h[0]))for(let M=0;M<3;M++){let E=(M+1)%3,x=h[M],_=h[E],S=Bo[d[M]],A=Bo[d[E]],b=`${x}_${_}`,T=`${_}_${x}`;T in u&&u[T]?(rc.dot(u[T].normal)<=r&&(f.push(S.x,S.y,S.z),f.push(A.x,A.y,A.z)),u[T]=null):b in u||(u[b]={index0:c[M],index1:c[E],normal:rc.clone()})}}for(let m in u)if(u[m]){let{index0:y,index1:g}=u[m];No.fromBufferAttribute(a,y),Fo.fromBufferAttribute(a,g),f.push(No.x,No.y,No.z),f.push(Fo.x,Fo.y,Fo.z)}this.setAttribute("position",new jt(f,3))}}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}},an=class{constructor(){this.type="Curve",this.arcLengthDivisions=200,this.needsUpdate=!1,this.cacheArcLengths=null}getPoint(){Yt("Curve: .getPoint() not implemented.")}getPointAt(t,e){let n=this.getUtoTmapping(t);return this.getPoint(n,e)}getPoints(t=5){let e=[];for(let n=0;n<=t;n++)e.push(this.getPoint(n/t));return e}getSpacedPoints(t=5){let e=[];for(let n=0;n<=t;n++)e.push(this.getPointAt(n/t));return e}getLength(){let t=this.getLengths();return t[t.length-1]}getLengths(t=this.arcLengthDivisions){if(this.cacheArcLengths&&this.cacheArcLengths.length===t+1&&!this.needsUpdate)return this.cacheArcLengths;this.needsUpdate=!1;let e=[],n,s=this.getPoint(0),r=0;e.push(0);for(let o=1;o<=t;o++)n=this.getPoint(o/t),r+=n.distanceTo(s),e.push(r),s=n;return this.cacheArcLengths=e,e}updateArcLengths(){this.needsUpdate=!0,this.getLengths()}getUtoTmapping(t,e=null){let n=this.getLengths(),s=0,r=n.length,o;e?o=e:o=t*n[r-1];let a=0,l=r-1,c;for(;a<=l;)if(s=Math.floor(a+(l-a)/2),c=n[s]-o,c<0)a=s+1;else if(c>0)l=s-1;else{l=s;break}if(s=l,n[s]===o)return s/(r-1);let d=n[s],u=n[s+1]-d,f=(o-d)/u;return(s+f)/(r-1)}getTangent(t,e){let s=t-1e-4,r=t+1e-4;s<0&&(s=0),r>1&&(r=1);let o=this.getPoint(s),a=this.getPoint(r),l=e||(o.isVector2?new at:new I);return l.copy(a).sub(o).normalize(),l}getTangentAt(t,e){let n=this.getUtoTmapping(t);return this.getTangent(n,e)}computeFrenetFrames(t,e=!1){let n=new I,s=[],r=[],o=[],a=new I,l=new re;for(let f=0;f<=t;f++){let m=f/t;s[f]=this.getTangentAt(m,new I)}r[0]=new I,o[0]=new I;let c=Number.MAX_VALUE,d=Math.abs(s[0].x),h=Math.abs(s[0].y),u=Math.abs(s[0].z);d<=c&&(c=d,n.set(1,0,0)),h<=c&&(c=h,n.set(0,1,0)),u<=c&&n.set(0,0,1),a.crossVectors(s[0],n).normalize(),r[0].crossVectors(s[0],a),o[0].crossVectors(s[0],r[0]);for(let f=1;f<=t;f++){if(r[f]=r[f-1].clone(),o[f]=o[f-1].clone(),a.crossVectors(s[f-1],s[f]),a.length()>Number.EPSILON){a.normalize();let m=Math.acos(Jt(s[f-1].dot(s[f]),-1,1));r[f].applyMatrix4(l.makeRotationAxis(a,m))}o[f].crossVectors(s[f],r[f])}if(e===!0){let f=Math.acos(Jt(r[0].dot(r[t]),-1,1));f/=t,s[0].dot(a.crossVectors(r[0],r[t]))>0&&(f=-f);for(let m=1;m<=t;m++)r[m].applyMatrix4(l.makeRotationAxis(s[m],f*m)),o[m].crossVectors(s[m],r[m])}return{tangents:s,normals:r,binormals:o}}clone(){return new this.constructor().copy(this)}copy(t){return this.arcLengthDivisions=t.arcLengthDivisions,this}toJSON(){let t={metadata:{version:4.7,type:"Curve",generator:"Curve.toJSON"}};return t.arcLengthDivisions=this.arcLengthDivisions,t.type=this.type,t}fromJSON(t){return this.arcLengthDivisions=t.arcLengthDivisions,this}},As=class extends an{constructor(t=0,e=0,n=1,s=1,r=0,o=Math.PI*2,a=!1,l=0){super(),this.isEllipseCurve=!0,this.type="EllipseCurve",this.aX=t,this.aY=e,this.xRadius=n,this.yRadius=s,this.aStartAngle=r,this.aEndAngle=o,this.aClockwise=a,this.aRotation=l}getPoint(t,e=new at){let n=e,s=Math.PI*2,r=this.aEndAngle-this.aStartAngle,o=Math.abs(r)<Number.EPSILON;for(;r<0;)r+=s;for(;r>s;)r-=s;r<Number.EPSILON&&(o?r=0:r=s),this.aClockwise===!0&&!o&&(r===s?r=-s:r=r-s);let a=this.aStartAngle+t*r,l=this.aX+this.xRadius*Math.cos(a),c=this.aY+this.yRadius*Math.sin(a);if(this.aRotation!==0){let d=Math.cos(this.aRotation),h=Math.sin(this.aRotation),u=l-this.aX,f=c-this.aY;l=u*d-f*h+this.aX,c=u*h+f*d+this.aY}return n.set(l,c)}copy(t){return super.copy(t),this.aX=t.aX,this.aY=t.aY,this.xRadius=t.xRadius,this.yRadius=t.yRadius,this.aStartAngle=t.aStartAngle,this.aEndAngle=t.aEndAngle,this.aClockwise=t.aClockwise,this.aRotation=t.aRotation,this}toJSON(){let t=super.toJSON();return t.aX=this.aX,t.aY=this.aY,t.xRadius=this.xRadius,t.yRadius=this.yRadius,t.aStartAngle=this.aStartAngle,t.aEndAngle=this.aEndAngle,t.aClockwise=this.aClockwise,t.aRotation=this.aRotation,t}fromJSON(t){return super.fromJSON(t),this.aX=t.aX,this.aY=t.aY,this.xRadius=t.xRadius,this.yRadius=t.yRadius,this.aStartAngle=t.aStartAngle,this.aEndAngle=t.aEndAngle,this.aClockwise=t.aClockwise,this.aRotation=t.aRotation,this}},aa=class extends As{constructor(t,e,n,s,r,o){super(t,e,n,n,s,r,o),this.isArcCurve=!0,this.type="ArcCurve"}};function Xc(){let i=0,t=0,e=0,n=0;function s(r,o,a,l){i=r,t=a,e=-3*r+3*o-2*a-l,n=2*r-2*o+a+l}return{initCatmullRom:function(r,o,a,l,c){s(o,a,c*(a-r),c*(l-o))},initNonuniformCatmullRom:function(r,o,a,l,c,d,h){let u=(o-r)/c-(a-r)/(c+d)+(a-o)/d,f=(a-o)/d-(l-o)/(d+h)+(l-a)/h;u*=d,f*=d,s(o,a,u,f)},calc:function(r){let o=r*r,a=o*r;return i+t*r+e*o+n*a}}}var au=new I,lu=new I,oc=new Xc,ac=new Xc,lc=new Xc,la=class extends an{constructor(t=[],e=!1,n="centripetal",s=.5){super(),this.isCatmullRomCurve3=!0,this.type="CatmullRomCurve3",this.points=t,this.closed=e,this.curveType=n,this.tension=s}getPoint(t,e=new I){let n=e,s=this.points,r=s.length,o=(r-(this.closed?0:1))*t,a=Math.floor(o),l=o-a;this.closed?a+=a>0?0:(Math.floor(Math.abs(a)/r)+1)*r:l===0&&a===r-1&&(a=r-2,l=1);let c,d;this.closed||a>0?c=s[(a-1)%r]:(lu.subVectors(s[0],s[1]).add(s[0]),c=lu);let h=s[a%r],u=s[(a+1)%r];if(this.closed||a+2<r?d=s[(a+2)%r]:(au.subVectors(s[r-1],s[r-2]).add(s[r-1]),d=au),this.curveType==="centripetal"||this.curveType==="chordal"){let f=this.curveType==="chordal"?.5:.25,m=Math.pow(c.distanceToSquared(h),f),y=Math.pow(h.distanceToSquared(u),f),g=Math.pow(u.distanceToSquared(d),f);y<1e-4&&(y=1),m<1e-4&&(m=y),g<1e-4&&(g=y),oc.initNonuniformCatmullRom(c.x,h.x,u.x,d.x,m,y,g),ac.initNonuniformCatmullRom(c.y,h.y,u.y,d.y,m,y,g),lc.initNonuniformCatmullRom(c.z,h.z,u.z,d.z,m,y,g)}else this.curveType==="catmullrom"&&(oc.initCatmullRom(c.x,h.x,u.x,d.x,this.tension),ac.initCatmullRom(c.y,h.y,u.y,d.y,this.tension),lc.initCatmullRom(c.z,h.z,u.z,d.z,this.tension));return n.set(oc.calc(l),ac.calc(l),lc.calc(l)),n}copy(t){super.copy(t),this.points=[];for(let e=0,n=t.points.length;e<n;e++){let s=t.points[e];this.points.push(s.clone())}return this.closed=t.closed,this.curveType=t.curveType,this.tension=t.tension,this}toJSON(){let t=super.toJSON();t.points=[];for(let e=0,n=this.points.length;e<n;e++){let s=this.points[e];t.points.push(s.toArray())}return t.closed=this.closed,t.curveType=this.curveType,t.tension=this.tension,t}fromJSON(t){super.fromJSON(t),this.points=[];for(let e=0,n=t.points.length;e<n;e++){let s=t.points[e];this.points.push(new I().fromArray(s))}return this.closed=t.closed,this.curveType=t.curveType,this.tension=t.tension,this}};function cu(i,t,e,n,s){let r=(n-t)*.5,o=(s-e)*.5,a=i*i,l=i*a;return(2*e-2*n+r+o)*l+(-3*e+3*n-2*r-o)*a+r*i+e}function Rf(i,t){let e=1-i;return e*e*t}function Cf(i,t){return 2*(1-i)*i*t}function If(i,t){return i*i*t}function cr(i,t,e,n){return Rf(i,t)+Cf(i,e)+If(i,n)}function Pf(i,t){let e=1-i;return e*e*e*t}function Lf(i,t){let e=1-i;return 3*e*e*i*t}function Df(i,t){return 3*(1-i)*i*i*t}function Uf(i,t){return i*i*i*t}function ur(i,t,e,n,s){return Pf(i,t)+Lf(i,e)+Df(i,n)+Uf(i,s)}var Er=class extends an{constructor(t=new at,e=new at,n=new at,s=new at){super(),this.isCubicBezierCurve=!0,this.type="CubicBezierCurve",this.v0=t,this.v1=e,this.v2=n,this.v3=s}getPoint(t,e=new at){let n=e,s=this.v0,r=this.v1,o=this.v2,a=this.v3;return n.set(ur(t,s.x,r.x,o.x,a.x),ur(t,s.y,r.y,o.y,a.y)),n}copy(t){return super.copy(t),this.v0.copy(t.v0),this.v1.copy(t.v1),this.v2.copy(t.v2),this.v3.copy(t.v3),this}toJSON(){let t=super.toJSON();return t.v0=this.v0.toArray(),t.v1=this.v1.toArray(),t.v2=this.v2.toArray(),t.v3=this.v3.toArray(),t}fromJSON(t){return super.fromJSON(t),this.v0.fromArray(t.v0),this.v1.fromArray(t.v1),this.v2.fromArray(t.v2),this.v3.fromArray(t.v3),this}},ca=class extends an{constructor(t=new I,e=new I,n=new I,s=new I){super(),this.isCubicBezierCurve3=!0,this.type="CubicBezierCurve3",this.v0=t,this.v1=e,this.v2=n,this.v3=s}getPoint(t,e=new I){let n=e,s=this.v0,r=this.v1,o=this.v2,a=this.v3;return n.set(ur(t,s.x,r.x,o.x,a.x),ur(t,s.y,r.y,o.y,a.y),ur(t,s.z,r.z,o.z,a.z)),n}copy(t){return super.copy(t),this.v0.copy(t.v0),this.v1.copy(t.v1),this.v2.copy(t.v2),this.v3.copy(t.v3),this}toJSON(){let t=super.toJSON();return t.v0=this.v0.toArray(),t.v1=this.v1.toArray(),t.v2=this.v2.toArray(),t.v3=this.v3.toArray(),t}fromJSON(t){return super.fromJSON(t),this.v0.fromArray(t.v0),this.v1.fromArray(t.v1),this.v2.fromArray(t.v2),this.v3.fromArray(t.v3),this}},Tr=class extends an{constructor(t=new at,e=new at){super(),this.isLineCurve=!0,this.type="LineCurve",this.v1=t,this.v2=e}getPoint(t,e=new at){let n=e;return t===1?n.copy(this.v2):(n.copy(this.v2).sub(this.v1),n.multiplyScalar(t).add(this.v1)),n}getPointAt(t,e){return this.getPoint(t,e)}getTangent(t,e=new at){return e.subVectors(this.v2,this.v1).normalize()}getTangentAt(t,e){return this.getTangent(t,e)}copy(t){return super.copy(t),this.v1.copy(t.v1),this.v2.copy(t.v2),this}toJSON(){let t=super.toJSON();return t.v1=this.v1.toArray(),t.v2=this.v2.toArray(),t}fromJSON(t){return super.fromJSON(t),this.v1.fromArray(t.v1),this.v2.fromArray(t.v2),this}},ua=class extends an{constructor(t=new I,e=new I){super(),this.isLineCurve3=!0,this.type="LineCurve3",this.v1=t,this.v2=e}getPoint(t,e=new I){let n=e;return t===1?n.copy(this.v2):(n.copy(this.v2).sub(this.v1),n.multiplyScalar(t).add(this.v1)),n}getPointAt(t,e){return this.getPoint(t,e)}getTangent(t,e=new I){return e.subVectors(this.v2,this.v1).normalize()}getTangentAt(t,e){return this.getTangent(t,e)}copy(t){return super.copy(t),this.v1.copy(t.v1),this.v2.copy(t.v2),this}toJSON(){let t=super.toJSON();return t.v1=this.v1.toArray(),t.v2=this.v2.toArray(),t}fromJSON(t){return super.fromJSON(t),this.v1.fromArray(t.v1),this.v2.fromArray(t.v2),this}},Ar=class extends an{constructor(t=new at,e=new at,n=new at){super(),this.isQuadraticBezierCurve=!0,this.type="QuadraticBezierCurve",this.v0=t,this.v1=e,this.v2=n}getPoint(t,e=new at){let n=e,s=this.v0,r=this.v1,o=this.v2;return n.set(cr(t,s.x,r.x,o.x),cr(t,s.y,r.y,o.y)),n}copy(t){return super.copy(t),this.v0.copy(t.v0),this.v1.copy(t.v1),this.v2.copy(t.v2),this}toJSON(){let t=super.toJSON();return t.v0=this.v0.toArray(),t.v1=this.v1.toArray(),t.v2=this.v2.toArray(),t}fromJSON(t){return super.fromJSON(t),this.v0.fromArray(t.v0),this.v1.fromArray(t.v1),this.v2.fromArray(t.v2),this}},ha=class extends an{constructor(t=new I,e=new I,n=new I){super(),this.isQuadraticBezierCurve3=!0,this.type="QuadraticBezierCurve3",this.v0=t,this.v1=e,this.v2=n}getPoint(t,e=new I){let n=e,s=this.v0,r=this.v1,o=this.v2;return n.set(cr(t,s.x,r.x,o.x),cr(t,s.y,r.y,o.y),cr(t,s.z,r.z,o.z)),n}copy(t){return super.copy(t),this.v0.copy(t.v0),this.v1.copy(t.v1),this.v2.copy(t.v2),this}toJSON(){let t=super.toJSON();return t.v0=this.v0.toArray(),t.v1=this.v1.toArray(),t.v2=this.v2.toArray(),t}fromJSON(t){return super.fromJSON(t),this.v0.fromArray(t.v0),this.v1.fromArray(t.v1),this.v2.fromArray(t.v2),this}},Rr=class extends an{constructor(t=[]){super(),this.isSplineCurve=!0,this.type="SplineCurve",this.points=t}getPoint(t,e=new at){let n=e,s=this.points,r=(s.length-1)*t,o=Math.floor(r),a=r-o,l=s[o===0?o:o-1],c=s[o],d=s[o>s.length-2?s.length-1:o+1],h=s[o>s.length-3?s.length-1:o+2];return n.set(cu(a,l.x,c.x,d.x,h.x),cu(a,l.y,c.y,d.y,h.y)),n}copy(t){super.copy(t),this.points=[];for(let e=0,n=t.points.length;e<n;e++){let s=t.points[e];this.points.push(s.clone())}return this}toJSON(){let t=super.toJSON();t.points=[];for(let e=0,n=this.points.length;e<n;e++){let s=this.points[e];t.points.push(s.toArray())}return t}fromJSON(t){super.fromJSON(t),this.points=[];for(let e=0,n=t.points.length;e<n;e++){let s=t.points[e];this.points.push(new at().fromArray(s))}return this}},gc=Object.freeze({__proto__:null,ArcCurve:aa,CatmullRomCurve3:la,CubicBezierCurve:Er,CubicBezierCurve3:ca,EllipseCurve:As,LineCurve:Tr,LineCurve3:ua,QuadraticBezierCurve:Ar,QuadraticBezierCurve3:ha,SplineCurve:Rr}),da=class extends an{constructor(){super(),this.type="CurvePath",this.curves=[],this.autoClose=!1}add(t){this.curves.push(t)}closePath(){let t=this.curves[0].getPoint(0),e=this.curves[this.curves.length-1].getPoint(1);if(!t.equals(e)){let n=t.isVector2===!0?"LineCurve":"LineCurve3";this.curves.push(new gc[n](e,t))}return this}getPoint(t,e){let n=t*this.getLength(),s=this.getCurveLengths(),r=0;for(;r<s.length;){if(s[r]>=n){let o=s[r]-n,a=this.curves[r],l=a.getLength(),c=l===0?0:1-o/l;return a.getPointAt(c,e)}r++}return null}getLength(){let t=this.getCurveLengths();return t[t.length-1]}updateArcLengths(){this.needsUpdate=!0,this.cacheLengths=null,this.getCurveLengths()}getCurveLengths(){if(this.cacheLengths&&this.cacheLengths.length===this.curves.length)return this.cacheLengths;let t=[],e=0;for(let n=0,s=this.curves.length;n<s;n++)e+=this.curves[n].getLength(),t.push(e);return this.cacheLengths=t,t}getSpacedPoints(t=40){let e=[];for(let n=0;n<=t;n++)e.push(this.getPoint(n/t));return this.autoClose&&e.push(e[0]),e}getPoints(t=12){let e=[],n;for(let s=0,r=this.curves;s<r.length;s++){let o=r[s],a=o.isEllipseCurve?t*2:o.isLineCurve||o.isLineCurve3?1:o.isSplineCurve?t*o.points.length:t,l=o.getPoints(a);for(let c=0;c<l.length;c++){let d=l[c];n&&n.equals(d)||(e.push(d),n=d)}}return this.autoClose&&e.length>1&&!e[e.length-1].equals(e[0])&&e.push(e[0]),e}copy(t){super.copy(t),this.curves=[];for(let e=0,n=t.curves.length;e<n;e++){let s=t.curves[e];this.curves.push(s.clone())}return this.autoClose=t.autoClose,this}toJSON(){let t=super.toJSON();t.autoClose=this.autoClose,t.curves=[];for(let e=0,n=this.curves.length;e<n;e++){let s=this.curves[e];t.curves.push(s.toJSON())}return t}fromJSON(t){super.fromJSON(t),this.autoClose=t.autoClose,this.curves=[];for(let e=0,n=t.curves.length;e<n;e++){let s=t.curves[e];this.curves.push(new gc[s.type]().fromJSON(s))}return this}},Cr=class extends da{constructor(t){super(),this.type="Path",this.currentPoint=new at,t&&this.setFromPoints(t)}setFromPoints(t){this.moveTo(t[0].x,t[0].y);for(let e=1,n=t.length;e<n;e++)this.lineTo(t[e].x,t[e].y);return this}moveTo(t,e){return this.currentPoint.set(t,e),this}lineTo(t,e){let n=new Tr(this.currentPoint.clone(),new at(t,e));return this.curves.push(n),this.currentPoint.set(t,e),this}quadraticCurveTo(t,e,n,s){let r=new Ar(this.currentPoint.clone(),new at(t,e),new at(n,s));return this.curves.push(r),this.currentPoint.set(n,s),this}bezierCurveTo(t,e,n,s,r,o){let a=new Er(this.currentPoint.clone(),new at(t,e),new at(n,s),new at(r,o));return this.curves.push(a),this.currentPoint.set(r,o),this}splineThru(t){let e=[this.currentPoint.clone()].concat(t),n=new Rr(e);return this.curves.push(n),this.currentPoint.copy(t[t.length-1]),this}arc(t,e,n,s,r,o){let a=this.currentPoint.x,l=this.currentPoint.y;return this.absarc(t+a,e+l,n,s,r,o),this}absarc(t,e,n,s,r,o){return this.absellipse(t,e,n,n,s,r,o),this}ellipse(t,e,n,s,r,o,a,l){let c=this.currentPoint.x,d=this.currentPoint.y;return this.absellipse(t+c,e+d,n,s,r,o,a,l),this}absellipse(t,e,n,s,r,o,a,l){let c=new As(t,e,n,s,r,o,a,l);if(this.curves.length>0){let h=c.getPoint(0);h.equals(this.currentPoint)||this.lineTo(h.x,h.y)}this.curves.push(c);let d=c.getPoint(1);return this.currentPoint.copy(d),this}copy(t){return super.copy(t),this.currentPoint.copy(t.currentPoint),this}toJSON(){let t=super.toJSON();return t.currentPoint=this.currentPoint.toArray(),t}fromJSON(t){return super.fromJSON(t),this.currentPoint.fromArray(t.currentPoint),this}},ii=class extends Cr{constructor(t){super(t),this.uuid=Ln(),this.type="Shape",this.holes=[]}getPointsHoles(t){let e=[];for(let n=0,s=this.holes.length;n<s;n++)e[n]=this.holes[n].getPoints(t);return e}extractPoints(t){return{shape:this.getPoints(t),holes:this.getPointsHoles(t)}}copy(t){super.copy(t),this.holes=[];for(let e=0,n=t.holes.length;e<n;e++){let s=t.holes[e];this.holes.push(s.clone())}return this}toJSON(){let t=super.toJSON();t.uuid=this.uuid,t.holes=[];for(let e=0,n=this.holes.length;e<n;e++){let s=this.holes[e];t.holes.push(s.toJSON())}return t}fromJSON(t){super.fromJSON(t),this.uuid=t.uuid,this.holes=[];for(let e=0,n=t.holes.length;e<n;e++){let s=t.holes[e];this.holes.push(new Cr().fromJSON(s))}return this}};function Nf(i,t,e=2){let n=t&&t.length,s=n?t[0]*e:i.length,r=sh(i,0,s,e,!0),o=[];if(!r||r.next===r.prev)return o;let a,l,c;if(n&&(r=kf(i,t,r,e)),i.length>80*e){a=i[0],l=i[1];let d=a,h=l;for(let u=e;u<s;u+=e){let f=i[u],m=i[u+1];f<a&&(a=f),m<l&&(l=m),f>d&&(d=f),m>h&&(h=m)}c=Math.max(d-a,h-l),c=c!==0?32767/c:0}return Ir(r,o,e,a,l,c,0),o}function sh(i,t,e,n,s){let r;if(s===Kf(i,t,e,n)>0)for(let o=t;o<e;o+=n)r=uu(o/n|0,i[o],i[o+1],r);else for(let o=e-n;o>=t;o-=n)r=uu(o/n|0,i[o],i[o+1],r);return r&&Rs(r,r.next)&&(Lr(r),r=r.next),r}function Bi(i,t){if(!i)return i;t||(t=i);let e=i,n;do if(n=!1,!e.steiner&&(Rs(e,e.next)||Se(e.prev,e,e.next)===0)){if(Lr(e),e=t=e.prev,e===e.next)break;n=!0}else e=e.next;while(n||e!==t);return t}function Ir(i,t,e,n,s,r,o){if(!i)return;!o&&r&&Xf(i,n,s,r);let a=i;for(;i.prev!==i.next;){let l=i.prev,c=i.next;if(r?Bf(i,n,s,r):Ff(i)){t.push(l.i,i.i,c.i),Lr(i),i=c.next,a=c.next;continue}if(i=c,i===a){o?o===1?(i=Of(Bi(i),t),Ir(i,t,e,n,s,r,2)):o===2&&zf(i,t,e,n,s,r):Ir(Bi(i),t,e,n,s,r,1);break}}}function Ff(i){let t=i.prev,e=i,n=i.next;if(Se(t,e,n)>=0)return!1;let s=t.x,r=e.x,o=n.x,a=t.y,l=e.y,c=n.y,d=Math.min(s,r,o),h=Math.min(a,l,c),u=Math.max(s,r,o),f=Math.max(a,l,c),m=n.next;for(;m!==t;){if(m.x>=d&&m.x<=u&&m.y>=h&&m.y<=f&&ar(s,a,r,l,o,c,m.x,m.y)&&Se(m.prev,m,m.next)>=0)return!1;m=m.next}return!0}function Bf(i,t,e,n){let s=i.prev,r=i,o=i.next;if(Se(s,r,o)>=0)return!1;let a=s.x,l=r.x,c=o.x,d=s.y,h=r.y,u=o.y,f=Math.min(a,l,c),m=Math.min(d,h,u),y=Math.max(a,l,c),g=Math.max(d,h,u),p=xc(f,m,t,e,n),M=xc(y,g,t,e,n),E=i.prevZ,x=i.nextZ;for(;E&&E.z>=p&&x&&x.z<=M;){if(E.x>=f&&E.x<=y&&E.y>=m&&E.y<=g&&E!==s&&E!==o&&ar(a,d,l,h,c,u,E.x,E.y)&&Se(E.prev,E,E.next)>=0||(E=E.prevZ,x.x>=f&&x.x<=y&&x.y>=m&&x.y<=g&&x!==s&&x!==o&&ar(a,d,l,h,c,u,x.x,x.y)&&Se(x.prev,x,x.next)>=0))return!1;x=x.nextZ}for(;E&&E.z>=p;){if(E.x>=f&&E.x<=y&&E.y>=m&&E.y<=g&&E!==s&&E!==o&&ar(a,d,l,h,c,u,E.x,E.y)&&Se(E.prev,E,E.next)>=0)return!1;E=E.prevZ}for(;x&&x.z<=M;){if(x.x>=f&&x.x<=y&&x.y>=m&&x.y<=g&&x!==s&&x!==o&&ar(a,d,l,h,c,u,x.x,x.y)&&Se(x.prev,x,x.next)>=0)return!1;x=x.nextZ}return!0}function Of(i,t){let e=i;do{let n=e.prev,s=e.next.next;!Rs(n,s)&&oh(n,e,e.next,s)&&Pr(n,s)&&Pr(s,n)&&(t.push(n.i,e.i,s.i),Lr(e),Lr(e.next),e=i=s),e=e.next}while(e!==i);return Bi(e)}function zf(i,t,e,n,s,r){let o=i;do{let a=o.next.next;for(;a!==o.prev;){if(o.i!==a.i&&$f(o,a)){let l=ah(o,a);o=Bi(o,o.next),l=Bi(l,l.next),Ir(o,t,e,n,s,r,0),Ir(l,t,e,n,s,r,0);return}a=a.next}o=o.next}while(o!==i)}function kf(i,t,e,n){let s=[];for(let r=0,o=t.length;r<o;r++){let a=t[r]*n,l=r<o-1?t[r+1]*n:i.length,c=sh(i,a,l,n,!1);c===c.next&&(c.steiner=!0),s.push(Yf(c))}s.sort(Hf);for(let r=0;r<s.length;r++)e=Vf(s[r],e);return e}function Hf(i,t){let e=i.x-t.x;if(e===0&&(e=i.y-t.y,e===0)){let n=(i.next.y-i.y)/(i.next.x-i.x),s=(t.next.y-t.y)/(t.next.x-t.x);e=n-s}return e}function Vf(i,t){let e=Gf(i,t);if(!e)return t;let n=ah(e,i);return Bi(n,n.next),Bi(e,e.next)}function Gf(i,t){let e=t,n=i.x,s=i.y,r=-1/0,o;if(Rs(i,e))return e;do{if(Rs(i,e.next))return e.next;if(s<=e.y&&s>=e.next.y&&e.next.y!==e.y){let h=e.x+(s-e.y)*(e.next.x-e.x)/(e.next.y-e.y);if(h<=n&&h>r&&(r=h,o=e.x<e.next.x?e:e.next,h===n))return o}e=e.next}while(e!==t);if(!o)return null;let a=o,l=o.x,c=o.y,d=1/0;e=o;do{if(n>=e.x&&e.x>=l&&n!==e.x&&rh(s<c?n:r,s,l,c,s<c?r:n,s,e.x,e.y)){let h=Math.abs(s-e.y)/(n-e.x);Pr(e,i)&&(h<d||h===d&&(e.x>o.x||e.x===o.x&&Wf(o,e)))&&(o=e,d=h)}e=e.next}while(e!==a);return o}function Wf(i,t){return Se(i.prev,i,t.prev)<0&&Se(t.next,i,i.next)<0}function Xf(i,t,e,n){let s=i;do s.z===0&&(s.z=xc(s.x,s.y,t,e,n)),s.prevZ=s.prev,s.nextZ=s.next,s=s.next;while(s!==i);s.prevZ.nextZ=null,s.prevZ=null,qf(s)}function qf(i){let t,e=1;do{let n=i,s;i=null;let r=null;for(t=0;n;){t++;let o=n,a=0;for(let c=0;c<e&&(a++,o=o.nextZ,!!o);c++);let l=e;for(;a>0||l>0&&o;)a!==0&&(l===0||!o||n.z<=o.z)?(s=n,n=n.nextZ,a--):(s=o,o=o.nextZ,l--),r?r.nextZ=s:i=s,s.prevZ=r,r=s;n=o}r.nextZ=null,e*=2}while(t>1);return i}function xc(i,t,e,n,s){return i=(i-e)*s|0,t=(t-n)*s|0,i=(i|i<<8)&16711935,i=(i|i<<4)&252645135,i=(i|i<<2)&858993459,i=(i|i<<1)&1431655765,t=(t|t<<8)&16711935,t=(t|t<<4)&252645135,t=(t|t<<2)&858993459,t=(t|t<<1)&1431655765,i|t<<1}function Yf(i){let t=i,e=i;do(t.x<e.x||t.x===e.x&&t.y<e.y)&&(e=t),t=t.next;while(t!==i);return e}function rh(i,t,e,n,s,r,o,a){return(s-o)*(t-a)>=(i-o)*(r-a)&&(i-o)*(n-a)>=(e-o)*(t-a)&&(e-o)*(r-a)>=(s-o)*(n-a)}function ar(i,t,e,n,s,r,o,a){return!(i===o&&t===a)&&rh(i,t,e,n,s,r,o,a)}function $f(i,t){return i.next.i!==t.i&&i.prev.i!==t.i&&!Zf(i,t)&&(Pr(i,t)&&Pr(t,i)&&Jf(i,t)&&(Se(i.prev,i,t.prev)||Se(i,t.prev,t))||Rs(i,t)&&Se(i.prev,i,i.next)>0&&Se(t.prev,t,t.next)>0)}function Se(i,t,e){return(t.y-i.y)*(e.x-t.x)-(t.x-i.x)*(e.y-t.y)}function Rs(i,t){return i.x===t.x&&i.y===t.y}function oh(i,t,e,n){let s=zo(Se(i,t,e)),r=zo(Se(i,t,n)),o=zo(Se(e,n,i)),a=zo(Se(e,n,t));return!!(s!==r&&o!==a||s===0&&Oo(i,e,t)||r===0&&Oo(i,n,t)||o===0&&Oo(e,i,n)||a===0&&Oo(e,t,n))}function Oo(i,t,e){return t.x<=Math.max(i.x,e.x)&&t.x>=Math.min(i.x,e.x)&&t.y<=Math.max(i.y,e.y)&&t.y>=Math.min(i.y,e.y)}function zo(i){return i>0?1:i<0?-1:0}function Zf(i,t){let e=i;do{if(e.i!==i.i&&e.next.i!==i.i&&e.i!==t.i&&e.next.i!==t.i&&oh(e,e.next,i,t))return!0;e=e.next}while(e!==i);return!1}function Pr(i,t){return Se(i.prev,i,i.next)<0?Se(i,t,i.next)>=0&&Se(i,i.prev,t)>=0:Se(i,t,i.prev)<0||Se(i,i.next,t)<0}function Jf(i,t){let e=i,n=!1,s=(i.x+t.x)/2,r=(i.y+t.y)/2;do e.y>r!=e.next.y>r&&e.next.y!==e.y&&s<(e.next.x-e.x)*(r-e.y)/(e.next.y-e.y)+e.x&&(n=!n),e=e.next;while(e!==i);return n}function ah(i,t){let e=yc(i.i,i.x,i.y),n=yc(t.i,t.x,t.y),s=i.next,r=t.prev;return i.next=t,t.prev=i,e.next=s,s.prev=e,n.next=e,e.prev=n,r.next=n,n.prev=r,n}function uu(i,t,e,n){let s=yc(i,t,e);return n?(s.next=n.next,s.prev=n,n.next.prev=s,n.next=s):(s.prev=s,s.next=s),s}function Lr(i){i.next.prev=i.prev,i.prev.next=i.next,i.prevZ&&(i.prevZ.nextZ=i.nextZ),i.nextZ&&(i.nextZ.prevZ=i.prevZ)}function yc(i,t,e){return{i,x:t,y:e,prev:null,next:null,z:0,prevZ:null,nextZ:null,steiner:!1}}function Kf(i,t,e,n){let s=0;for(let r=t,o=e-n;r<e;r+=n)s+=(i[o]-i[r])*(i[r+1]+i[o+1]),o=r;return s}var _c=class{static triangulate(t,e,n=2){return Nf(t,e,n)}},Pn=class i{static area(t){let e=t.length,n=0;for(let s=e-1,r=0;r<e;s=r++)n+=t[s].x*t[r].y-t[r].x*t[s].y;return n*.5}static isClockWise(t){return i.area(t)<0}static triangulateShape(t,e){let n=[],s=[],r=[];hu(t),du(n,t);let o=t.length;e.forEach(hu);for(let l=0;l<e.length;l++)s.push(o),o+=e[l].length,du(n,e[l]);let a=_c.triangulate(n,s);for(let l=0;l<a.length;l+=3)r.push(a.slice(l,l+3));return r}};function hu(i){let t=i.length;t>2&&i[t-1].equals(i[0])&&i.pop()}function du(i,t){for(let e=0;e<t.length;e++)i.push(t[e].x),i.push(t[e].y)}var Dr=class i extends fe{constructor(t=new ii([new at(.5,.5),new at(-.5,.5),new at(-.5,-.5),new at(.5,-.5)]),e={}){super(),this.type="ExtrudeGeometry",this.parameters={shapes:t,options:e},t=Array.isArray(t)?t:[t];let n=this,s=[],r=[];for(let a=0,l=t.length;a<l;a++){let c=t[a];o(c)}this.setAttribute("position",new jt(s,3)),this.setAttribute("uv",new jt(r,2)),this.computeVertexNormals();function o(a){let l=[],c=e.curveSegments!==void 0?e.curveSegments:12,d=e.steps!==void 0?e.steps:1,h=e.depth!==void 0?e.depth:1,u=e.bevelEnabled!==void 0?e.bevelEnabled:!0,f=e.bevelThickness!==void 0?e.bevelThickness:.2,m=e.bevelSize!==void 0?e.bevelSize:f-.1,y=e.bevelOffset!==void 0?e.bevelOffset:0,g=e.bevelSegments!==void 0?e.bevelSegments:3,p=e.extrudePath,M=e.UVGenerator!==void 0?e.UVGenerator:jf,E,x=!1,_,S,A,b;if(p){E=p.getSpacedPoints(d),x=!0,u=!1;let G=p.isCatmullRomCurve3?p.closed:!1;_=p.computeFrenetFrames(d,G),S=new I,A=new I,b=new I}u||(g=0,f=0,m=0,y=0);let T=a.extractPoints(c),C=T.shape,N=T.holes;if(!Pn.isClockWise(C)){C=C.reverse();for(let G=0,it=N.length;G<it;G++){let ut=N[G];Pn.isClockWise(ut)&&(N[G]=ut.reverse())}}function z(G){let ut=10000000000000001e-36,ht=G[0];for(let dt=1;dt<=G.length;dt++){let At=dt%G.length,St=G[At],Ft=St.x-ht.x,Vt=St.y-ht.y,D=Ft*Ft+Vt*Vt,Gt=Math.max(Math.abs(St.x),Math.abs(St.y),Math.abs(ht.x),Math.abs(ht.y)),qt=ut*Gt*Gt;if(D<=qt){G.splice(At,1),dt--;continue}ht=St}}z(C),N.forEach(z);let L=N.length,V=C;for(let G=0;G<L;G++){let it=N[G];C=C.concat(it)}function $(G,it,ut){return it||$t("ExtrudeGeometry: vec does not exist"),G.clone().addScaledVector(it,ut)}let J=C.length;function rt(G,it,ut){let ht,dt,At,St=G.x-it.x,Ft=G.y-it.y,Vt=ut.x-G.x,D=ut.y-G.y,Gt=St*St+Ft*Ft,qt=St*D-Ft*Vt;if(Math.abs(qt)>Number.EPSILON){let R=Math.sqrt(Gt),v=Math.sqrt(Vt*Vt+D*D),P=it.x-Ft/R,H=it.y+St/R,K=ut.x-D/v,ft=ut.y+Vt/v,gt=((K-P)*D-(ft-H)*Vt)/(St*D-Ft*Vt);ht=P+St*gt-G.x,dt=H+Ft*gt-G.y;let Q=ht*ht+dt*dt;if(Q<=2)return new at(ht,dt);At=Math.sqrt(Q/2)}else{let R=!1;St>Number.EPSILON?Vt>Number.EPSILON&&(R=!0):St<-Number.EPSILON?Vt<-Number.EPSILON&&(R=!0):Math.sign(Ft)===Math.sign(D)&&(R=!0),R?(ht=-Ft,dt=St,At=Math.sqrt(Gt)):(ht=St,dt=Ft,At=Math.sqrt(Gt/2))}return new at(ht/At,dt/At)}let k=[];for(let G=0,it=V.length,ut=it-1,ht=G+1;G<it;G++,ut++,ht++)ut===it&&(ut=0),ht===it&&(ht=0),k[G]=rt(V[G],V[ut],V[ht]);let Z=[],U,st=k.concat();for(let G=0,it=L;G<it;G++){let ut=N[G];U=[];for(let ht=0,dt=ut.length,At=dt-1,St=ht+1;ht<dt;ht++,At++,St++)At===dt&&(At=0),St===dt&&(St=0),U[ht]=rt(ut[ht],ut[At],ut[St]);Z.push(U),st=st.concat(U)}let ot;if(g===0)ot=Pn.triangulateShape(V,N);else{let G=[],it=[];for(let ut=0;ut<g;ut++){let ht=ut/g,dt=f*Math.cos(ht*Math.PI/2),At=m*Math.sin(ht*Math.PI/2)+y;for(let St=0,Ft=V.length;St<Ft;St++){let Vt=$(V[St],k[St],At);ct(Vt.x,Vt.y,-dt),ht===0&&G.push(Vt)}for(let St=0,Ft=L;St<Ft;St++){let Vt=N[St];U=Z[St];let D=[];for(let Gt=0,qt=Vt.length;Gt<qt;Gt++){let R=$(Vt[Gt],U[Gt],At);ct(R.x,R.y,-dt),ht===0&&D.push(R)}ht===0&&it.push(D)}}ot=Pn.triangulateShape(G,it)}let lt=ot.length,It=m+y;for(let G=0;G<J;G++){let it=u?$(C[G],st[G],It):C[G];x?(A.copy(_.normals[0]).multiplyScalar(it.x),S.copy(_.binormals[0]).multiplyScalar(it.y),b.copy(E[0]).add(A).add(S),ct(b.x,b.y,b.z)):ct(it.x,it.y,0)}for(let G=1;G<=d;G++)for(let it=0;it<J;it++){let ut=u?$(C[it],st[it],It):C[it];x?(A.copy(_.normals[G]).multiplyScalar(ut.x),S.copy(_.binormals[G]).multiplyScalar(ut.y),b.copy(E[G]).add(A).add(S),ct(b.x,b.y,b.z)):ct(ut.x,ut.y,h/d*G)}for(let G=g-1;G>=0;G--){let it=G/g,ut=f*Math.cos(it*Math.PI/2),ht=m*Math.sin(it*Math.PI/2)+y;for(let dt=0,At=V.length;dt<At;dt++){let St=$(V[dt],k[dt],ht);ct(St.x,St.y,h+ut)}for(let dt=0,At=N.length;dt<At;dt++){let St=N[dt];U=Z[dt];for(let Ft=0,Vt=St.length;Ft<Vt;Ft++){let D=$(St[Ft],U[Ft],ht);x?ct(D.x,D.y+E[d-1].y,E[d-1].x+ut):ct(D.x,D.y,h+ut)}}}bt(),q();function bt(){let G=s.length/3;if(u){let it=0,ut=J*it;for(let ht=0;ht<lt;ht++){let dt=ot[ht];mt(dt[2]+ut,dt[1]+ut,dt[0]+ut)}it=d+g*2,ut=J*it;for(let ht=0;ht<lt;ht++){let dt=ot[ht];mt(dt[0]+ut,dt[1]+ut,dt[2]+ut)}}else{for(let it=0;it<lt;it++){let ut=ot[it];mt(ut[2],ut[1],ut[0])}for(let it=0;it<lt;it++){let ut=ot[it];mt(ut[0]+J*d,ut[1]+J*d,ut[2]+J*d)}}n.addGroup(G,s.length/3-G,0)}function q(){let G=s.length/3,it=0;Y(V,it),it+=V.length;for(let ut=0,ht=N.length;ut<ht;ut++){let dt=N[ut];Y(dt,it),it+=dt.length}n.addGroup(G,s.length/3-G,1)}function Y(G,it){let ut=G.length;for(;--ut>=0;){let ht=ut,dt=ut-1;dt<0&&(dt=G.length-1);for(let At=0,St=d+g*2;At<St;At++){let Ft=J*At,Vt=J*(At+1),D=it+ht+Ft,Gt=it+dt+Ft,qt=it+dt+Vt,R=it+ht+Vt;et(D,Gt,qt,R)}}}function ct(G,it,ut){l.push(G),l.push(it),l.push(ut)}function mt(G,it,ut){_t(G),_t(it),_t(ut);let ht=s.length/3,dt=M.generateTopUV(n,s,ht-3,ht-2,ht-1);Ht(dt[0]),Ht(dt[1]),Ht(dt[2])}function et(G,it,ut,ht){_t(G),_t(it),_t(ht),_t(it),_t(ut),_t(ht);let dt=s.length/3,At=M.generateSideWallUV(n,s,dt-6,dt-3,dt-2,dt-1);Ht(At[0]),Ht(At[1]),Ht(At[3]),Ht(At[1]),Ht(At[2]),Ht(At[3])}function _t(G){s.push(l[G*3+0]),s.push(l[G*3+1]),s.push(l[G*3+2])}function Ht(G){r.push(G.x),r.push(G.y)}}}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}toJSON(){let t=super.toJSON(),e=this.parameters.shapes,n=this.parameters.options;return Qf(e,n,t)}static fromJSON(t,e){let n=[];for(let r=0,o=t.shapes.length;r<o;r++){let a=e[t.shapes[r]];n.push(a)}let s=t.options.extrudePath;return s!==void 0&&(t.options.extrudePath=new gc[s.type]().fromJSON(s)),new i(n,t.options)}},jf={generateTopUV:function(i,t,e,n,s){let r=t[e*3],o=t[e*3+1],a=t[n*3],l=t[n*3+1],c=t[s*3],d=t[s*3+1];return[new at(r,o),new at(a,l),new at(c,d)]},generateSideWallUV:function(i,t,e,n,s,r){let o=t[e*3],a=t[e*3+1],l=t[e*3+2],c=t[n*3],d=t[n*3+1],h=t[n*3+2],u=t[s*3],f=t[s*3+1],m=t[s*3+2],y=t[r*3],g=t[r*3+1],p=t[r*3+2];return Math.abs(a-d)<Math.abs(o-c)?[new at(o,1-l),new at(c,1-h),new at(u,1-m),new at(y,1-p)]:[new at(a,1-l),new at(d,1-h),new at(f,1-m),new at(g,1-p)]}};function Qf(i,t,e){if(e.shapes=[],Array.isArray(i))for(let n=0,s=i.length;n<s;n++){let r=i[n];e.shapes.push(r.uuid)}else e.shapes.push(i.uuid);return e.options=Object.assign({},t),t.extrudePath!==void 0&&(e.options.extrudePath=t.extrudePath.toJSON()),e}var gi=class i extends fe{constructor(t=[new at(0,-.5),new at(.5,0),new at(0,.5)],e=12,n=0,s=Math.PI*2){super(),this.type="LatheGeometry",this.parameters={points:t,segments:e,phiStart:n,phiLength:s},e=Math.floor(e),s=Jt(s,0,Math.PI*2);let r=[],o=[],a=[],l=[],c=[],d=1/e,h=new I,u=new at,f=new I,m=new I,y=new I,g=0,p=0;for(let M=0;M<=t.length-1;M++)switch(M){case 0:g=t[M+1].x-t[M].x,p=t[M+1].y-t[M].y,f.x=p*1,f.y=-g,f.z=p*0,y.copy(f),f.normalize(),l.push(f.x,f.y,f.z);break;case t.length-1:l.push(y.x,y.y,y.z);break;default:g=t[M+1].x-t[M].x,p=t[M+1].y-t[M].y,f.x=p*1,f.y=-g,f.z=p*0,m.copy(f),f.x+=y.x,f.y+=y.y,f.z+=y.z,f.normalize(),l.push(f.x,f.y,f.z),y.copy(m)}for(let M=0;M<=e;M++){let E=n+M*d*s,x=Math.sin(E),_=Math.cos(E);for(let S=0;S<=t.length-1;S++){h.x=t[S].x*x,h.y=t[S].y,h.z=t[S].x*_,o.push(h.x,h.y,h.z),u.x=M/e,u.y=S/(t.length-1),a.push(u.x,u.y);let A=l[3*S+0]*x,b=l[3*S+1],T=l[3*S+0]*_;c.push(A,b,T)}}for(let M=0;M<e;M++)for(let E=0;E<t.length-1;E++){let x=E+M*t.length,_=x,S=x+t.length,A=x+t.length+1,b=x+1;r.push(_,S,b),r.push(A,b,S)}this.setIndex(r),this.setAttribute("position",new jt(o,3)),this.setAttribute("uv",new jt(a,2)),this.setAttribute("normal",new jt(c,3))}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}static fromJSON(t){return new i(t.points,t.segments,t.phiStart,t.phiLength)}};var si=class i extends fe{constructor(t=1,e=1,n=1,s=1){super(),this.type="PlaneGeometry",this.parameters={width:t,height:e,widthSegments:n,heightSegments:s};let r=t/2,o=e/2,a=Math.floor(n),l=Math.floor(s),c=a+1,d=l+1,h=t/a,u=e/l,f=[],m=[],y=[],g=[];for(let p=0;p<d;p++){let M=p*u-o;for(let E=0;E<c;E++){let x=E*h-r;m.push(x,-M,0),y.push(0,0,1),g.push(E/a),g.push(1-p/l)}}for(let p=0;p<l;p++)for(let M=0;M<a;M++){let E=M+c*p,x=M+c*(p+1),_=M+1+c*(p+1),S=M+1+c*p;f.push(E,x,S),f.push(x,_,S)}this.setIndex(f),this.setAttribute("position",new jt(m,3)),this.setAttribute("normal",new jt(y,3)),this.setAttribute("uv",new jt(g,2))}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}static fromJSON(t){return new i(t.width,t.height,t.widthSegments,t.heightSegments)}};var Ur=class i extends fe{constructor(t=new ii([new at(0,.5),new at(-.5,-.5),new at(.5,-.5)]),e=12){super(),this.type="ShapeGeometry",this.parameters={shapes:t,curveSegments:e};let n=[],s=[],r=[],o=[],a=0,l=0;if(Array.isArray(t)===!1)c(t);else for(let d=0;d<t.length;d++)c(t[d]),this.addGroup(a,l,d),a+=l,l=0;this.setIndex(n),this.setAttribute("position",new jt(s,3)),this.setAttribute("normal",new jt(r,3)),this.setAttribute("uv",new jt(o,2));function c(d){let h=s.length/3,u=d.extractPoints(e),f=u.shape,m=u.holes;Pn.isClockWise(f)===!1&&(f=f.reverse());for(let g=0,p=m.length;g<p;g++){let M=m[g];Pn.isClockWise(M)===!0&&(m[g]=M.reverse())}let y=Pn.triangulateShape(f,m);for(let g=0,p=m.length;g<p;g++){let M=m[g];f=f.concat(M)}for(let g=0,p=f.length;g<p;g++){let M=f[g];s.push(M.x,M.y,0),r.push(0,0,1),o.push(M.x,M.y)}for(let g=0,p=y.length;g<p;g++){let M=y[g],E=M[0]+h,x=M[1]+h,_=M[2]+h;n.push(E,x,_),l+=3}}}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}toJSON(){let t=super.toJSON(),e=this.parameters.shapes;return tp(e,t)}static fromJSON(t,e){let n=[];for(let s=0,r=t.shapes.length;s<r;s++){let o=e[t.shapes[s]];n.push(o)}return new i(n,t.curveSegments)}};function tp(i,t){if(t.shapes=[],Array.isArray(i))for(let e=0,n=i.length;e<n;e++){let s=i[e];t.shapes.push(s.uuid)}else t.shapes.push(i.uuid);return t}var Cs=class i extends fe{constructor(t=1,e=32,n=16,s=0,r=Math.PI*2,o=0,a=Math.PI){super(),this.type="SphereGeometry",this.parameters={radius:t,widthSegments:e,heightSegments:n,phiStart:s,phiLength:r,thetaStart:o,thetaLength:a},e=Math.max(3,Math.floor(e)),n=Math.max(2,Math.floor(n));let l=Math.min(o+a,Math.PI),c=0,d=[],h=new I,u=new I,f=[],m=[],y=[],g=[];for(let p=0;p<=n;p++){let M=[],E=p/n,x=o+E*a,_=t*Math.cos(x),S=Math.sqrt(t*t-_*_),A=0;p===0&&o===0?A=.5/e:p===n&&l===Math.PI&&(A=-.5/e);for(let b=0;b<=e;b++){let T=b/e,C=s+T*r;h.x=-S*Math.cos(C),h.y=_,h.z=S*Math.sin(C),m.push(h.x,h.y,h.z),u.copy(h).normalize(),y.push(u.x,u.y,u.z),g.push(T+A,1-E),M.push(c++)}d.push(M)}for(let p=0;p<n;p++)for(let M=0;M<e;M++){let E=d[p][M+1],x=d[p][M],_=d[p+1][M],S=d[p+1][M+1];(p!==0||o>0)&&f.push(E,x,S),(p!==n-1||l<Math.PI)&&f.push(x,_,S)}this.setIndex(f),this.setAttribute("position",new jt(m,3)),this.setAttribute("normal",new jt(y,3)),this.setAttribute("uv",new jt(g,2))}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}static fromJSON(t){return new i(t.radius,t.widthSegments,t.heightSegments,t.phiStart,t.phiLength,t.thetaStart,t.thetaLength)}};var Is=class i extends fe{constructor(t=1,e=.4,n=12,s=48,r=Math.PI*2,o=0,a=Math.PI*2){super(),this.type="TorusGeometry",this.parameters={radius:t,tube:e,radialSegments:n,tubularSegments:s,arc:r,thetaStart:o,thetaLength:a},n=Math.floor(n),s=Math.floor(s);let l=[],c=[],d=[],h=[],u=new I,f=new I,m=new I;for(let y=0;y<=n;y++){let g=o+y/n*a;for(let p=0;p<=s;p++){let M=p/s*r;f.x=(t+e*Math.cos(g))*Math.cos(M),f.y=(t+e*Math.cos(g))*Math.sin(M),f.z=e*Math.sin(g),c.push(f.x,f.y,f.z),u.x=t*Math.cos(M),u.y=t*Math.sin(M),m.subVectors(f,u).normalize(),d.push(m.x,m.y,m.z),h.push(p/s),h.push(y/n)}}for(let y=1;y<=n;y++)for(let g=1;g<=s;g++){let p=(s+1)*y+g-1,M=(s+1)*(y-1)+g-1,E=(s+1)*(y-1)+g,x=(s+1)*y+g;l.push(p,M,x),l.push(M,E,x)}this.setIndex(l),this.setAttribute("position",new jt(c,3)),this.setAttribute("normal",new jt(d,3)),this.setAttribute("uv",new jt(h,2))}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}static fromJSON(t){return new i(t.radius,t.tube,t.radialSegments,t.tubularSegments,t.arc,t.thetaStart,t.thetaLength)}};var Nr=class extends fe{constructor(t=null){if(super(),this.type="WireframeGeometry",this.parameters={geometry:t},t!==null){let e=[],n=new Set,s=new I,r=new I;if(t.index!==null){let o=t.attributes.position,a=t.index,l=t.groups;l.length===0&&(l=[{start:0,count:a.count,materialIndex:0}]);for(let c=0,d=l.length;c<d;++c){let h=l[c],u=h.start,f=h.count;for(let m=u,y=u+f;m<y;m+=3)for(let g=0;g<3;g++){let p=a.getX(m+g),M=a.getX(m+(g+1)%3);s.fromBufferAttribute(o,p),r.fromBufferAttribute(o,M),fu(s,r,n)===!0&&(e.push(s.x,s.y,s.z),e.push(r.x,r.y,r.z))}}}else{let o=t.attributes.position;for(let a=0,l=o.count/3;a<l;a++)for(let c=0;c<3;c++){let d=3*a+c,h=3*a+(c+1)%3;s.fromBufferAttribute(o,d),r.fromBufferAttribute(o,h),fu(s,r,n)===!0&&(e.push(s.x,s.y,s.z),e.push(r.x,r.y,r.z))}}this.setAttribute("position",new jt(e,3))}}copy(t){return super.copy(t),this.parameters=Object.assign({},t.parameters),this}};function fu(i,t,e){let n=`${i.x},${i.y},${i.z}-${t.x},${t.y},${t.z}`,s=`${t.x},${t.y},${t.z}-${i.x},${i.y},${i.z}`;return e.has(n)===!0||e.has(s)===!0?!1:(e.add(n),e.add(s),!0)}function Hi(i){let t={};for(let e in i){t[e]={};for(let n in i[e]){let s=i[e][n];if(pu(s))s.isRenderTargetTexture?(Yt("UniformsUtils: Textures of render targets cannot be cloned via cloneUniforms() or mergeUniforms()."),t[e][n]=null):t[e][n]=s.clone();else if(Array.isArray(s))if(pu(s[0])){let r=[];for(let o=0,a=s.length;o<a;o++)r[o]=s[o].clone();t[e][n]=r}else t[e][n]=s.slice();else t[e][n]=s}}return t}function Ye(i){let t={};for(let e=0;e<i.length;e++){let n=Hi(i[e]);for(let s in n)t[s]=n[s]}return t}function pu(i){return i&&(i.isColor||i.isMatrix3||i.isMatrix4||i.isVector2||i.isVector3||i.isVector4||i.isTexture||i.isQuaternion)}function ep(i){let t=[];for(let e=0;e<i.length;e++)t.push(i[e].clone());return t}function qc(i){let t=i.getRenderTarget();return t===null?i.outputColorSpace:t.isXRRenderTarget===!0?t.texture.colorSpace:ie.workingColorSpace}var Ei={clone:Hi,merge:Ye},np=`void main() {
	gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}`,ip=`void main() {
	gl_FragColor = vec4( 1.0, 0.0, 0.0, 1.0 );
}`,pe=class extends On{constructor(t){super(),this.isShaderMaterial=!0,this.type="ShaderMaterial",this.defines={},this.uniforms={},this.uniformsGroups=[],this.vertexShader=np,this.fragmentShader=ip,this.linewidth=1,this.wireframe=!1,this.wireframeLinewidth=1,this.fog=!1,this.lights=!1,this.clipping=!1,this.forceSinglePass=!0,this.extensions={clipCullDistance:!1,multiDraw:!1},this.defaultAttributeValues={color:[1,1,1],uv:[0,0],uv1:[0,0]},this.index0AttributeName=void 0,this.uniformsNeedUpdate=!1,this.glslVersion=null,t!==void 0&&this.setValues(t)}copy(t){return super.copy(t),this.fragmentShader=t.fragmentShader,this.vertexShader=t.vertexShader,this.uniforms=Hi(t.uniforms),this.uniformsGroups=ep(t.uniformsGroups),this.defines=Object.assign({},t.defines),this.wireframe=t.wireframe,this.wireframeLinewidth=t.wireframeLinewidth,this.fog=t.fog,this.lights=t.lights,this.clipping=t.clipping,this.extensions=Object.assign({},t.extensions),this.glslVersion=t.glslVersion,this.defaultAttributeValues=Object.assign({},t.defaultAttributeValues),this.index0AttributeName=t.index0AttributeName,this.uniformsNeedUpdate=t.uniformsNeedUpdate,this}toJSON(t){let e=super.toJSON(t);e.glslVersion=this.glslVersion,e.uniforms={};for(let s in this.uniforms){let o=this.uniforms[s].value;o&&o.isTexture?e.uniforms[s]={type:"t",value:o.toJSON(t).uuid}:o&&o.isColor?e.uniforms[s]={type:"c",value:o.getHex()}:o&&o.isVector2?e.uniforms[s]={type:"v2",value:o.toArray()}:o&&o.isVector3?e.uniforms[s]={type:"v3",value:o.toArray()}:o&&o.isVector4?e.uniforms[s]={type:"v4",value:o.toArray()}:o&&o.isMatrix3?e.uniforms[s]={type:"m3",value:o.toArray()}:o&&o.isMatrix4?e.uniforms[s]={type:"m4",value:o.toArray()}:e.uniforms[s]={value:o}}Object.keys(this.defines).length>0&&(e.defines=this.defines),e.vertexShader=this.vertexShader,e.fragmentShader=this.fragmentShader,e.lights=this.lights,e.clipping=this.clipping;let n={};for(let s in this.extensions)this.extensions[s]===!0&&(n[s]=!0);return Object.keys(n).length>0&&(e.extensions=n),e}fromJSON(t,e){if(super.fromJSON(t,e),t.uniforms!==void 0)for(let n in t.uniforms){let s=t.uniforms[n];switch(this.uniforms[n]={},s.type){case"t":this.uniforms[n].value=e[s.value]||null;break;case"c":this.uniforms[n].value=new Xt().setHex(s.value);break;case"v2":this.uniforms[n].value=new at().fromArray(s.value);break;case"v3":this.uniforms[n].value=new I().fromArray(s.value);break;case"v4":this.uniforms[n].value=new oe().fromArray(s.value);break;case"m3":this.uniforms[n].value=new Kt().fromArray(s.value);break;case"m4":this.uniforms[n].value=new re().fromArray(s.value);break;default:this.uniforms[n].value=s.value}}if(t.defines!==void 0&&(this.defines=t.defines),t.vertexShader!==void 0&&(this.vertexShader=t.vertexShader),t.fragmentShader!==void 0&&(this.fragmentShader=t.fragmentShader),t.glslVersion!==void 0&&(this.glslVersion=t.glslVersion),t.extensions!==void 0)for(let n in t.extensions)this.extensions[n]=t.extensions[n];return t.lights!==void 0&&(this.lights=t.lights),t.clipping!==void 0&&(this.clipping=t.clipping),this}},Ps=class extends pe{constructor(t){super(t),this.isRawShaderMaterial=!0,this.type="RawShaderMaterial"}},zn=class extends On{constructor(t){super(),this.isMeshStandardMaterial=!0,this.type="MeshStandardMaterial",this.defines={STANDARD:""},this.color=new Xt(16777215),this.roughness=1,this.metalness=0,this.map=null,this.lightMap=null,this.lightMapIntensity=1,this.aoMap=null,this.aoMapIntensity=1,this.emissive=new Xt(0),this.emissiveIntensity=1,this.emissiveMap=null,this.bumpMap=null,this.bumpScale=1,this.normalMap=null,this.normalMapType=io,this.normalScale=new at(1,1),this.displacementMap=null,this.displacementScale=1,this.displacementBias=0,this.roughnessMap=null,this.metalnessMap=null,this.alphaMap=null,this.envMap=null,this.envMapRotation=new Fn,this.envMapIntensity=1,this.wireframe=!1,this.wireframeLinewidth=1,this.wireframeLinecap="round",this.wireframeLinejoin="round",this.flatShading=!1,this.fog=!0,this.setValues(t)}copy(t){return super.copy(t),this.defines={STANDARD:""},this.color.copy(t.color),this.roughness=t.roughness,this.metalness=t.metalness,this.map=t.map,this.lightMap=t.lightMap,this.lightMapIntensity=t.lightMapIntensity,this.aoMap=t.aoMap,this.aoMapIntensity=t.aoMapIntensity,this.emissive.copy(t.emissive),this.emissiveMap=t.emissiveMap,this.emissiveIntensity=t.emissiveIntensity,this.bumpMap=t.bumpMap,this.bumpScale=t.bumpScale,this.normalMap=t.normalMap,this.normalMapType=t.normalMapType,this.normalScale.copy(t.normalScale),this.displacementMap=t.displacementMap,this.displacementScale=t.displacementScale,this.displacementBias=t.displacementBias,this.roughnessMap=t.roughnessMap,this.metalnessMap=t.metalnessMap,this.alphaMap=t.alphaMap,this.envMap=t.envMap,this.envMapRotation.copy(t.envMapRotation),this.envMapIntensity=t.envMapIntensity,this.wireframe=t.wireframe,this.wireframeLinewidth=t.wireframeLinewidth,this.wireframeLinecap=t.wireframeLinecap,this.wireframeLinejoin=t.wireframeLinejoin,this.flatShading=t.flatShading,this.fog=t.fog,this}},Fr=class extends zn{constructor(t){super(),this.isMeshPhysicalMaterial=!0,this.defines={STANDARD:"",PHYSICAL:""},this.type="MeshPhysicalMaterial",this.anisotropyRotation=0,this.anisotropyMap=null,this.clearcoatMap=null,this.clearcoatRoughness=0,this.clearcoatRoughnessMap=null,this.clearcoatNormalScale=new at(1,1),this.clearcoatNormalMap=null,this.ior=1.5,Object.defineProperty(this,"reflectivity",{get:function(){return Jt(2.5*(this.ior-1)/(this.ior+1),0,1)},set:function(e){this.ior=(1+.4*e)/(1-.4*e)}}),this.iridescenceMap=null,this.iridescenceIOR=1.3,this.iridescenceThicknessRange=[100,400],this.iridescenceThicknessMap=null,this.sheenColor=new Xt(0),this.sheenColorMap=null,this.sheenRoughness=1,this.sheenRoughnessMap=null,this.transmissionMap=null,this.thickness=0,this.thicknessMap=null,this.attenuationDistance=1/0,this.attenuationColor=new Xt(1,1,1),this.specularIntensity=1,this.specularIntensityMap=null,this.specularColor=new Xt(1,1,1),this.specularColorMap=null,this._anisotropy=0,this._clearcoat=0,this._dispersion=0,this._iridescence=0,this._retroreflectivity=0,this._sheen=0,this._transmission=0,this.setValues(t)}get anisotropy(){return this._anisotropy}set anisotropy(t){this._anisotropy>0!=t>0&&this.version++,this._anisotropy=t}get clearcoat(){return this._clearcoat}set clearcoat(t){this._clearcoat>0!=t>0&&this.version++,this._clearcoat=t}get iridescence(){return this._iridescence}set iridescence(t){this._iridescence>0!=t>0&&this.version++,this._iridescence=t}get dispersion(){return this._dispersion}set dispersion(t){this._dispersion>0!=t>0&&this.version++,this._dispersion=t}get retroreflectivity(){return this._retroreflectivity}set retroreflectivity(t){this._retroreflectivity>0!=t>0&&this.version++,this._retroreflectivity=t}get sheen(){return this._sheen}set sheen(t){this._sheen>0!=t>0&&this.version++,this._sheen=t}get transmission(){return this._transmission}set transmission(t){this._transmission>0!=t>0&&this.version++,this._transmission=t}copy(t){return super.copy(t),this.defines={STANDARD:"",PHYSICAL:""},this.anisotropy=t.anisotropy,this.anisotropyRotation=t.anisotropyRotation,this.anisotropyMap=t.anisotropyMap,this.clearcoat=t.clearcoat,this.clearcoatMap=t.clearcoatMap,this.clearcoatRoughness=t.clearcoatRoughness,this.clearcoatRoughnessMap=t.clearcoatRoughnessMap,this.clearcoatNormalMap=t.clearcoatNormalMap,this.clearcoatNormalScale.copy(t.clearcoatNormalScale),this.dispersion=t.dispersion,this.ior=t.ior,this.iridescence=t.iridescence,this.iridescenceMap=t.iridescenceMap,this.iridescenceIOR=t.iridescenceIOR,this.iridescenceThicknessRange=[...t.iridescenceThicknessRange],this.iridescenceThicknessMap=t.iridescenceThicknessMap,this.retroreflectivity=t.retroreflectivity,this.sheen=t.sheen,this.sheenColor.copy(t.sheenColor),this.sheenColorMap=t.sheenColorMap,this.sheenRoughness=t.sheenRoughness,this.sheenRoughnessMap=t.sheenRoughnessMap,this.transmission=t.transmission,this.transmissionMap=t.transmissionMap,this.thickness=t.thickness,this.thicknessMap=t.thicknessMap,this.attenuationDistance=t.attenuationDistance,this.attenuationColor.copy(t.attenuationColor),this.specularIntensity=t.specularIntensity,this.specularIntensityMap=t.specularIntensityMap,this.specularColor.copy(t.specularColor),this.specularColorMap=t.specularColorMap,this}};var Br=class extends On{constructor(t){super(),this.isMeshLambertMaterial=!0,this.type="MeshLambertMaterial",this.color=new Xt(16777215),this.map=null,this.lightMap=null,this.lightMapIntensity=1,this.aoMap=null,this.aoMapIntensity=1,this.emissive=new Xt(0),this.emissiveIntensity=1,this.emissiveMap=null,this.bumpMap=null,this.bumpScale=1,this.normalMap=null,this.normalMapType=io,this.normalScale=new at(1,1),this.displacementMap=null,this.displacementScale=1,this.displacementBias=0,this.specularMap=null,this.alphaMap=null,this.envMap=null,this.envMapRotation=new Fn,this.combine=Aa,this.reflectivity=1,this.envMapIntensity=1,this.refractionRatio=.98,this.wireframe=!1,this.wireframeLinewidth=1,this.wireframeLinecap="round",this.wireframeLinejoin="round",this.flatShading=!1,this.fog=!0,this.setValues(t)}copy(t){return super.copy(t),this.color.copy(t.color),this.map=t.map,this.lightMap=t.lightMap,this.lightMapIntensity=t.lightMapIntensity,this.aoMap=t.aoMap,this.aoMapIntensity=t.aoMapIntensity,this.emissive.copy(t.emissive),this.emissiveMap=t.emissiveMap,this.emissiveIntensity=t.emissiveIntensity,this.bumpMap=t.bumpMap,this.bumpScale=t.bumpScale,this.normalMap=t.normalMap,this.normalMapType=t.normalMapType,this.normalScale.copy(t.normalScale),this.displacementMap=t.displacementMap,this.displacementScale=t.displacementScale,this.displacementBias=t.displacementBias,this.specularMap=t.specularMap,this.alphaMap=t.alphaMap,this.envMap=t.envMap,this.envMapRotation.copy(t.envMapRotation),this.combine=t.combine,this.reflectivity=t.reflectivity,this.envMapIntensity=t.envMapIntensity,this.refractionRatio=t.refractionRatio,this.wireframe=t.wireframe,this.wireframeLinewidth=t.wireframeLinewidth,this.wireframeLinecap=t.wireframeLinecap,this.wireframeLinejoin=t.wireframeLinejoin,this.flatShading=t.flatShading,this.fog=t.fog,this}},fa=class extends On{constructor(t){super(),this.isMeshDepthMaterial=!0,this.type="MeshDepthMaterial",this.depthPacking=Gu,this.map=null,this.alphaMap=null,this.displacementMap=null,this.displacementScale=1,this.displacementBias=0,this.wireframe=!1,this.wireframeLinewidth=1,this.setValues(t)}copy(t){return super.copy(t),this.depthPacking=t.depthPacking,this.map=t.map,this.alphaMap=t.alphaMap,this.displacementMap=t.displacementMap,this.displacementScale=t.displacementScale,this.displacementBias=t.displacementBias,this.wireframe=t.wireframe,this.wireframeLinewidth=t.wireframeLinewidth,this}},pa=class extends On{constructor(t){super(),this.isMeshDistanceMaterial=!0,this.type="MeshDistanceMaterial",this.map=null,this.alphaMap=null,this.displacementMap=null,this.displacementScale=1,this.displacementBias=0,this.setValues(t)}copy(t){return super.copy(t),this.map=t.map,this.alphaMap=t.alphaMap,this.displacementMap=t.displacementMap,this.displacementScale=t.displacementScale,this.displacementBias=t.displacementBias,this}};function ls(i,t){return!i||i.constructor===t?i:typeof t.BYTES_PER_ELEMENT=="number"?new t(i):Array.prototype.slice.call(i)}function cc(i){return i!==void 0&&i.inTangents!==void 0&&i.outTangents!==void 0}var xi=class{constructor(t,e,n,s){this.parameterPositions=t,this._cachedIndex=0,this.resultBuffer=s!==void 0?s:new e.constructor(n),this.sampleValues=e,this.valueSize=n,this.settings=null,this.DefaultSettings_={}}evaluate(t){let e=this.parameterPositions,n=this._cachedIndex,s=e[n],r=e[n-1];n:{t:{let o;e:{i:if(!(t<s)){for(let a=n+2;;){if(s===void 0){if(t<r)break i;return n=e.length,this._cachedIndex=n,this.copySampleValue_(n-1)}if(n===a)break;if(r=s,s=e[++n],t<s)break t}o=e.length;break e}if(!(t>=r)){let a=e[1];t<a&&(n=2,r=a);for(let l=n-2;;){if(r===void 0)return this._cachedIndex=0,this.copySampleValue_(0);if(n===l)break;if(s=r,r=e[--n-1],t>=r)break t}o=n,n=0;break e}break n}for(;n<o;){let a=n+o>>>1;t<e[a]?o=a:n=a+1}if(s=e[n],r=e[n-1],r===void 0)return this._cachedIndex=0,this.copySampleValue_(0);if(s===void 0)return n=e.length,this._cachedIndex=n,this.copySampleValue_(n-1)}this._cachedIndex=n,this.intervalChanged_(n,r,s)}return this.interpolate_(n,r,t,s)}getSettings_(){return this.settings||this.DefaultSettings_}copySampleValue_(t){let e=this.resultBuffer,n=this.sampleValues,s=this.valueSize,r=t*s;for(let o=0;o!==s;++o)e[o]=n[r+o];return e}interpolate_(){throw new Error("THREE.Interpolant: Call to abstract method.")}intervalChanged_(){}},ma=class extends xi{constructor(t,e,n,s){super(t,e,n,s),this._weightPrev=-0,this._offsetPrev=-0,this._weightNext=-0,this._offsetNext=-0,this.DefaultSettings_={endingStart:fc,endingEnd:fc}}intervalChanged_(t,e,n){let s=this.parameterPositions,r=t-2,o=t+1,a=s[r],l=s[o];if(a===void 0)switch(this.getSettings_().endingStart){case pc:r=t,a=2*e-n;break;case mc:r=s.length-2,a=e+s[r]-s[r+1];break;default:r=t,a=n}if(l===void 0)switch(this.getSettings_().endingEnd){case pc:o=t,l=2*n-e;break;case mc:o=1,l=n+s[1]-s[0];break;default:o=t-1,l=e}let c=(n-e)*.5,d=this.valueSize;this._weightPrev=c/(e-a),this._weightNext=c/(l-n),this._offsetPrev=r*d,this._offsetNext=o*d}interpolate_(t,e,n,s){let r=this.resultBuffer,o=this.sampleValues,a=this.valueSize,l=t*a,c=l-a,d=this._offsetPrev,h=this._offsetNext,u=this._weightPrev,f=this._weightNext,m=(n-e)/(s-e),y=m*m,g=y*m,p=-u*g+2*u*y-u*m,M=(1+u)*g+(-1.5-2*u)*y+(-.5+u)*m+1,E=(-1-f)*g+(1.5+f)*y+.5*m,x=f*g-f*y;for(let _=0;_!==a;++_)r[_]=p*o[d+_]+M*o[c+_]+E*o[l+_]+x*o[h+_];return r}},ga=class extends xi{constructor(t,e,n,s){super(t,e,n,s)}interpolate_(t,e,n,s){let r=this.resultBuffer,o=this.sampleValues,a=this.valueSize,l=t*a,c=l-a,d=(n-e)/(s-e),h=1-d;for(let u=0;u!==a;++u)r[u]=o[c+u]*h+o[l+u]*d;return r}},xa=class extends xi{constructor(t,e,n,s){super(t,e,n,s)}interpolate_(t){return this.copySampleValue_(t-1)}},ya=class extends xi{interpolate_(t,e,n,s){let r=this.resultBuffer,o=this.sampleValues,a=this.valueSize,l=t*a,c=l-a,d=this.inTangents,h=this.outTangents;if(!d||!h){let m=(n-e)/(s-e),y=1-m;for(let g=0;g!==a;++g)r[g]=o[c+g]*y+o[l+g]*m;return r}let u=a*2,f=t-1;for(let m=0;m!==a;++m){let y=o[c+m],g=o[l+m],p=f*u+m*2,M=h[p],E=h[p+1],x=t*u+m*2,_=d[x],S=d[x+1],A=rp(n,e,M,_,s);r[m]=lh(A,y,E,S,g)}return r}};function lh(i,t,e,n,s){let r=1-i;return r*r*r*t+3*r*r*i*e+3*r*i*i*n+i*i*i*s}function sp(i,t,e,n,s){let r=1-i;return 3*r*r*(e-t)+6*r*i*(n-e)+3*i*i*(s-n)}function rp(i,t,e,n,s){let r=(i-t)/(s-t);for(let o=0;o<8;o++){let a=lh(r,t,e,n,s)-i;if(Math.abs(a)<1e-10)break;let l=sp(r,t,e,n,s);if(Math.abs(l)<1e-10)break;r=Math.max(0,Math.min(1,r-a/l))}return r}var ln=class{constructor(t,e,n,s){if(t===void 0)throw new Error("THREE.KeyframeTrack: track name is undefined");if(e===void 0||e.length===0)throw new Error("THREE.KeyframeTrack: no keyframes in track named "+t);this.name=t,this.times=ls(e,this.TimeBufferType),this.values=ls(n,this.ValueBufferType),this.setInterpolation(s||this.DefaultInterpolation)}static toJSON(t){let e=t.constructor,n;if(e.toJSON!==this.toJSON)n=e.toJSON(t);else{n={name:t.name,times:ls(t.times,Array),values:ls(t.values,Array)};let s=t.getInterpolation();s!==t.DefaultInterpolation&&(n.interpolation=s),cc(t.settings)&&(n.settings={inTangents:ls(t.settings.inTangents,Array),outTangents:ls(t.settings.outTangents,Array)})}return n.type=t.ValueTypeName,n}InterpolantFactoryMethodDiscrete(t){return new xa(this.times,this.values,this.getValueSize(),t)}InterpolantFactoryMethodLinear(t){return new ga(this.times,this.values,this.getValueSize(),t)}InterpolantFactoryMethodSmooth(t){return new ma(this.times,this.values,this.getValueSize(),t)}InterpolantFactoryMethodBezier(t){let e=new ya(this.times,this.values,this.getValueSize(),t);return this.settings&&(e.inTangents=this.settings.inTangents,e.outTangents=this.settings.outTangents),e}setInterpolation(t){let e;switch(t){case hr:e=this.InterpolantFactoryMethodDiscrete;break;case ta:e=this.InterpolantFactoryMethodLinear;break;case Go:e=this.InterpolantFactoryMethodSmooth;break;case dc:e=this.InterpolantFactoryMethodBezier;break}if(e===void 0){let n="unsupported interpolation for "+this.ValueTypeName+" keyframe track named "+this.name;if(this.createInterpolant===void 0)if(t!==this.DefaultInterpolation)this.setInterpolation(this.DefaultInterpolation);else throw new Error(n);return Yt("KeyframeTrack:",n),this}return this.createInterpolant=e,this}getInterpolation(){switch(this.createInterpolant){case this.InterpolantFactoryMethodDiscrete:return hr;case this.InterpolantFactoryMethodLinear:return ta;case this.InterpolantFactoryMethodSmooth:return Go;case this.InterpolantFactoryMethodBezier:return dc}}getValueSize(){return this.values.length/this.times.length}shift(t){if(t!==0){let e=this.times;for(let n=0,s=e.length;n!==s;++n)e[n]+=t}return this}scale(t){if(t!==1){let e=this.times;for(let n=0,s=e.length;n!==s;++n)e[n]*=t;cc(this.settings)&&(mu(this.settings.inTangents,t),mu(this.settings.outTangents,t))}return this}trim(t,e){let n=this.times,s=n.length,r=0,o=s-1;for(;r!==s&&n[r]<t;)++r;for(;o!==-1&&n[o]>e;)--o;if(++o,r!==0||o!==s){r>=o&&(o=Math.max(o,1),r=o-1);let a=this.getValueSize();this.times=n.slice(r,o),this.values=this.values.slice(r*a,o*a)}return this}validate(){let t=!0,e=this.getValueSize();e-Math.floor(e)!==0&&($t("KeyframeTrack: Invalid value size in track.",this),t=!1);let n=this.times,s=this.values,r=n.length;r===0&&($t("KeyframeTrack: Track is empty.",this),t=!1);let o=null;for(let a=0;a!==r;a++){let l=n[a];if(typeof l=="number"&&isNaN(l)){$t("KeyframeTrack: Time is not a valid number.",this,a,l),t=!1;break}if(o!==null&&o>l){$t("KeyframeTrack: Out of order keys.",this,a,l,o),t=!1;break}o=l}if(s!==void 0&&qd(s))for(let a=0,l=s.length;a!==l;++a){let c=s[a];if(isNaN(c)){$t("KeyframeTrack: Value is not a valid number.",this,a,c),t=!1;break}}return t}optimize(){let t=this.times.slice(),e=this.values.slice(),n=this.getValueSize(),s=this.getInterpolation()===Go,r=t.length-1,o=1;for(let a=1;a<r;++a){let l=!1,c=t[a],d=t[a+1];if(c!==d&&(a!==1||c!==t[0]))if(s)l=!0;else{let h=a*n,u=h-n,f=h+n;for(let m=0;m!==n;++m){let y=e[h+m];if(y!==e[u+m]||y!==e[f+m]){l=!0;break}}}if(l){if(a!==o){t[o]=t[a];let h=a*n,u=o*n;for(let f=0;f!==n;++f)e[u+f]=e[h+f]}++o}}if(r>0){t[o]=t[r];for(let a=r*n,l=o*n,c=0;c!==n;++c)e[l+c]=e[a+c];++o}return o!==t.length?(this.times=t.slice(0,o),this.values=e.slice(0,o*n)):(this.times=t,this.values=e),this}clone(){let t=this.times.slice(),e=this.values.slice(),n=this.constructor,s=new n(this.name,t,e);return s.createInterpolant=this.createInterpolant,cc(this.settings)&&(s.settings={inTangents:this.settings.inTangents.slice(),outTangents:this.settings.outTangents.slice()}),s}};function mu(i,t){for(let e=0,n=i.length;e!==n;e+=2)i[e]*=t}ln.prototype.ValueTypeName="";ln.prototype.TimeBufferType=Float32Array;ln.prototype.ValueBufferType=Float32Array;ln.prototype.DefaultInterpolation=ta;var yi=class extends ln{constructor(t,e,n){super(t,e,n)}};yi.prototype.ValueTypeName="bool";yi.prototype.ValueBufferType=Array;yi.prototype.DefaultInterpolation=hr;yi.prototype.InterpolantFactoryMethodLinear=void 0;yi.prototype.InterpolantFactoryMethodSmooth=void 0;var _a=class extends ln{constructor(t,e,n,s){super(t,e,n,s)}};_a.prototype.ValueTypeName="color";var va=class extends ln{constructor(t,e,n,s){super(t,e,n,s)}};va.prototype.ValueTypeName="number";var ba=class extends xi{constructor(t,e,n,s){super(t,e,n,s)}interpolate_(t,e,n,s){let r=this.resultBuffer,o=this.sampleValues,a=this.valueSize,l=(n-e)/(s-e),c=t*a;for(let d=c+a;c!==d;c+=4)Nn.slerpFlat(r,0,o,c-a,o,c,l);return r}},Or=class extends ln{constructor(t,e,n,s){super(t,e,n,s)}InterpolantFactoryMethodLinear(t){return new ba(this.times,this.values,this.getValueSize(),t)}};Or.prototype.ValueTypeName="quaternion";Or.prototype.InterpolantFactoryMethodSmooth=void 0;var _i=class extends ln{constructor(t,e,n){super(t,e,n)}};_i.prototype.ValueTypeName="string";_i.prototype.ValueBufferType=Array;_i.prototype.DefaultInterpolation=hr;_i.prototype.InterpolantFactoryMethodLinear=void 0;_i.prototype.InterpolantFactoryMethodSmooth=void 0;var Ma=class extends ln{constructor(t,e,n,s){super(t,e,n,s)}};Ma.prototype.ValueTypeName="vector";var Xo={enabled:!1,files:{},add:function(i,t){this.enabled!==!1&&(gu(i)||(this.files[i]=t))},get:function(i){if(this.enabled!==!1&&!gu(i))return this.files[i]},remove:function(i){delete this.files[i]},clear:function(){this.files={}}};function gu(i){try{let t=i.slice(i.indexOf(":")+1);return new URL(t).protocol==="blob:"}catch{return!1}}var Sa=class{constructor(t,e,n){let s=this,r=!1,o=0,a=0,l,c=[];this.onStart=void 0,this.onLoad=t,this.onProgress=e,this.onError=n,this._abortController=null,this.itemStart=function(d){a++,r===!1&&s.onStart!==void 0&&s.onStart(d,o,a),r=!0},this.itemEnd=function(d){o++,s.onProgress!==void 0&&s.onProgress(d,o,a),o===a&&(r=!1,s.onLoad!==void 0&&s.onLoad())},this.itemError=function(d){s.onError!==void 0&&s.onError(d)},this.resolveURL=function(d){return d=d.normalize("NFC"),l?l(d):d},this.setURLModifier=function(d){return l=d,this},this.addHandler=function(d,h){return c.push(d,h),this},this.removeHandler=function(d){let h=c.indexOf(d);return h!==-1&&c.splice(h,2),this},this.getHandler=function(d){for(let h=0,u=c.length;h<u;h+=2){let f=c[h],m=c[h+1];if(f.global&&(f.lastIndex=0),f.test(d))return m}return null},this.abort=function(){return this.abortController.abort(),this._abortController=null,this}}get abortController(){return this._abortController||(this._abortController=new AbortController),this._abortController}},ch=new Sa,Ls=class{constructor(t){this.manager=t!==void 0?t:ch,this.crossOrigin="anonymous",this.withCredentials=!1,this.path="",this.resourcePath="",this.requestHeader={},typeof __THREE_DEVTOOLS__<"u"&&__THREE_DEVTOOLS__.dispatchEvent(new CustomEvent("observe",{detail:this}))}load(){}loadAsync(t,e){let n=this;return new Promise(function(s,r){n.load(t,s,e,r)})}parse(){}setCrossOrigin(t){return this.crossOrigin=t,this}setWithCredentials(t){return this.withCredentials=t,this}setPath(t){return this.path=t,this}setResourcePath(t){return this.resourcePath=t,this}setRequestHeader(t){return this.requestHeader=t,this}abort(){return this}};Ls.DEFAULT_MATERIAL_NAME="__DEFAULT";var cs=new WeakMap,wa=class extends Ls{constructor(t){super(t)}load(t,e,n,s){this.path!==void 0&&(t=this.path+t),t=this.manager.resolveURL(t);let r=this,o=Xo.get(`image:${t}`);if(o!==void 0){if(o.complete===!0)r.manager.itemStart(t),setTimeout(function(){e&&e(o),r.manager.itemEnd(t)},0);else{let h=cs.get(o);h===void 0&&(h=[],cs.set(o,h)),h.push({onLoad:e,onError:s})}return o}let a=ys("img");function l(){d(),e&&e(this);let h=cs.get(this)||[];for(let u=0;u<h.length;u++){let f=h[u];f.onLoad&&f.onLoad(this)}cs.delete(this),r.manager.itemEnd(t)}function c(h){d(),s&&s(h),Xo.remove(`image:${t}`);let u=cs.get(this)||[];for(let f=0;f<u.length;f++){let m=u[f];m.onError&&m.onError(h)}cs.delete(this),r.manager.itemError(t),r.manager.itemEnd(t)}function d(){a.removeEventListener("load",l,!1),a.removeEventListener("error",c,!1)}return a.addEventListener("load",l,!1),a.addEventListener("error",c,!1),t.slice(0,5)!=="data:"&&this.crossOrigin!==void 0&&(a.crossOrigin=this.crossOrigin),Xo.add(`image:${t}`,a),r.manager.itemStart(t),a.src=t,a}};var zr=class extends Ls{constructor(t){super(t)}load(t,e,n,s){let r=new We,o=new wa(this.manager);return o.setCrossOrigin(this.crossOrigin),o.setPath(this.path),o.load(t,function(a){r.image=a,r.needsUpdate=!0,e!==void 0&&e(r)},n,s),r}},Ds=class extends Ue{constructor(t,e=1){super(),this.isLight=!0,this.type="Light",this.color=new Xt(t),this.intensity=e}copy(t,e){return super.copy(t,e),this.color.copy(t.color),this.intensity=t.intensity,this}toJSON(t){let e=super.toJSON(t);return e.object.color=this.color.getHex(),e.object.intensity=this.intensity,e}},kr=class extends Ds{constructor(t,e,n){super(t,n),this.isHemisphereLight=!0,this.type="HemisphereLight",this.position.copy(Ue.DEFAULT_UP),this.updateMatrix(),this.groundColor=new Xt(e)}copy(t,e){return super.copy(t,e),this.groundColor.copy(t.groundColor),this}toJSON(t){let e=super.toJSON(t);return e.object.groundColor=this.groundColor.getHex(),e}},uc=new re,xu=new I,yu=new I,Hr=class{constructor(t){this.camera=t,this.intensity=1,this.bias=0,this.biasNode=null,this.normalBias=0,this.radius=1,this.blurSamples=8,this.mapSize=new at(512,512),this.mapType=en,this.map=null,this.mapPass=null,this.matrix=new re,this.autoUpdate=!0,this.needsUpdate=!1,this._frustum=new Es,this._frameExtents=new at(1,1),this._viewportCount=1,this._viewports=[new oe(0,0,1,1)]}getViewportCount(){return this._viewportCount}getCamera(){return this.camera}getFrustum(){return this._frustum}updateMatrices(t){let e=this.camera;xu.setFromMatrixPosition(t.matrixWorld),e.position.copy(xu),yu.setFromMatrixPosition(t.target.matrixWorld),e.lookAt(yu),e.updateMatrixWorld(),this._updateMatrix(e,this.matrix,this._frustum)}_updateMatrix(t,e,n,s){uc.multiplyMatrices(t.projectionMatrix,t.matrixWorldInverse),n.setFromProjectionMatrix(uc,t.coordinateSystem,t.reversedDepth);let r=this._frameExtents,o=s?s.z/r.x:1,a=s?s.w/r.y:1,l=s?s.x/r.x:0,c=s?s.y/r.y:0;t.coordinateSystem===xs||t.reversedDepth?e.set(.5*o,0,0,.5*o+l,0,.5*a,0,.5*a+c,0,0,1,0,0,0,0,1):e.set(.5*o,0,0,.5*o+l,0,.5*a,0,.5*a+c,0,0,.5,.5,0,0,0,1),e.multiply(uc)}getViewport(t){return this._viewports[t]}getFrameExtents(){return this._frameExtents}dispose(){this.map&&this.map.dispose(),this.mapPass&&this.mapPass.dispose()}copy(t){return this.camera=t.camera.clone(),this.intensity=t.intensity,this.bias=t.bias,this.radius=t.radius,this.autoUpdate=t.autoUpdate,this.needsUpdate=t.needsUpdate,this.normalBias=t.normalBias,this.blurSamples=t.blurSamples,this.mapSize.copy(t.mapSize),this.biasNode=t.biasNode,this}clone(){return new this.constructor().copy(this)}toJSON(){let t={};return t.intensity=this.intensity,t.bias=this.bias,t.normalBias=this.normalBias,t.radius=this.radius,t.blurSamples=this.blurSamples,t.mapSize=this.mapSize.toArray(),t.camera=this.camera.toJSON(!1).object,delete t.camera.matrix,t}},ko=new I,Ho=new Nn,Cn=new I,Vr=class extends Ue{constructor(){super(),this.isCamera=!0,this.type="Camera",this.matrixWorldInverse=new re,this.projectionMatrix=new re,this.projectionMatrixInverse=new re,this.coordinateSystem=vn,this._reversedDepth=!1}get reversedDepth(){return this._reversedDepth}copy(t,e){return super.copy(t,e),this.matrixWorldInverse.copy(t.matrixWorldInverse),this.projectionMatrix.copy(t.projectionMatrix),this.projectionMatrixInverse.copy(t.projectionMatrixInverse),this.coordinateSystem=t.coordinateSystem,this}getWorldDirection(t){return super.getWorldDirection(t).negate()}updateMatrixWorld(t){super.updateMatrixWorld(t),this.matrixWorld.decompose(ko,Ho,Cn),Cn.x===1&&Cn.y===1&&Cn.z===1?this.matrixWorldInverse.copy(this.matrixWorld).invert():this.matrixWorldInverse.compose(ko,Ho,Cn.set(1,1,1)).invert()}updateWorldMatrix(t,e,n=!1){super.updateWorldMatrix(t,e,n),this.matrixWorld.decompose(ko,Ho,Cn),Cn.x===1&&Cn.y===1&&Cn.z===1?this.matrixWorldInverse.copy(this.matrixWorld).invert():this.matrixWorldInverse.compose(ko,Ho,Cn.set(1,1,1)).invert()}clone(){return new this.constructor().copy(this)}},fi=new I,_u=new at,vu=new at,Je=class extends Vr{constructor(t=50,e=1,n=.1,s=2e3){super(),this.isPerspectiveCamera=!0,this.type="PerspectiveCamera",this.fov=t,this.zoom=1,this.near=n,this.far=s,this.focus=10,this.aspect=e,this.view=null,this.filmGauge=35,this.filmOffset=0,this.updateProjectionMatrix()}copy(t,e){return super.copy(t,e),this.fov=t.fov,this.zoom=t.zoom,this.near=t.near,this.far=t.far,this.focus=t.focus,this.aspect=t.aspect,this.view=t.view===null?null:Object.assign({},t.view),this.filmGauge=t.filmGauge,this.filmOffset=t.filmOffset,this}setFocalLength(t){let e=.5*this.getFilmHeight()/t;this.fov=vs*2*Math.atan(e),this.updateProjectionMatrix()}getFocalLength(){let t=Math.tan(ps*.5*this.fov);return .5*this.getFilmHeight()/t}getEffectiveFOV(){return vs*2*Math.atan(Math.tan(ps*.5*this.fov)/this.zoom)}getFilmWidth(){return this.filmGauge*Math.min(this.aspect,1)}getFilmHeight(){return this.filmGauge/Math.max(this.aspect,1)}getViewBounds(t,e,n){fi.set(-1,-1,.5).applyMatrix4(this.projectionMatrixInverse),e.set(fi.x,fi.y).multiplyScalar(-t/fi.z),fi.set(1,1,.5).applyMatrix4(this.projectionMatrixInverse),n.set(fi.x,fi.y).multiplyScalar(-t/fi.z)}getViewSize(t,e){return this.getViewBounds(t,_u,vu),e.subVectors(vu,_u)}setViewOffset(t,e,n,s,r,o){this.aspect=t/e,this.view===null&&(this.view={enabled:!0,fullWidth:1,fullHeight:1,offsetX:0,offsetY:0,width:1,height:1}),this.view.enabled=!0,this.view.fullWidth=t,this.view.fullHeight=e,this.view.offsetX=n,this.view.offsetY=s,this.view.width=r,this.view.height=o,this.updateProjectionMatrix()}clearViewOffset(){this.view!==null&&(this.view.enabled=!1),this.updateProjectionMatrix()}updateProjectionMatrix(){let t=this.near,e=t*Math.tan(ps*.5*this.fov)/this.zoom,n=2*e,s=this.aspect*n,r=-.5*s,o=this.view;if(this.view!==null&&this.view.enabled){let l=o.fullWidth,c=o.fullHeight;r+=o.offsetX*s/l,e-=o.offsetY*n/c,s*=o.width/l,n*=o.height/c}let a=this.filmOffset;a!==0&&(r+=t*a/this.getFilmWidth()),this.projectionMatrix.makePerspective(r,r+s,e,e-n,t,this.far,this.coordinateSystem,this.reversedDepth),this.projectionMatrixInverse.copy(this.projectionMatrix).invert()}toJSON(t){let e=super.toJSON(t);return e.object.fov=this.fov,e.object.zoom=this.zoom,e.object.near=this.near,e.object.far=this.far,e.object.focus=this.focus,e.object.aspect=this.aspect,this.view!==null&&(e.object.view=Object.assign({},this.view)),e.object.filmGauge=this.filmGauge,e.object.filmOffset=this.filmOffset,e}};var vc=class extends Hr{constructor(){super(new Je(90,1,.5,500)),this.isPointLightShadow=!0}},Gr=class extends Ds{constructor(t,e,n=0,s=2){super(t,e),this.isPointLight=!0,this.type="PointLight",this.distance=n,this.decay=s,this.shadow=new vc}get power(){return this.intensity*4*Math.PI}set power(t){this.intensity=t/(4*Math.PI)}dispose(){super.dispose(),this.shadow.dispose()}copy(t,e){return super.copy(t,e),this.distance=t.distance,this.decay=t.decay,this.shadow=t.shadow.clone(),this}toJSON(t){let e=super.toJSON(t);return e.object.distance=this.distance,e.object.decay=this.decay,e.object.shadow=this.shadow.toJSON(),e}},kn=class extends Vr{constructor(t=-1,e=1,n=1,s=-1,r=.1,o=2e3){super(),this.isOrthographicCamera=!0,this.type="OrthographicCamera",this.zoom=1,this.view=null,this.left=t,this.right=e,this.top=n,this.bottom=s,this.near=r,this.far=o,this.updateProjectionMatrix()}copy(t,e){return super.copy(t,e),this.left=t.left,this.right=t.right,this.top=t.top,this.bottom=t.bottom,this.near=t.near,this.far=t.far,this.zoom=t.zoom,this.view=t.view===null?null:Object.assign({},t.view),this}setViewOffset(t,e,n,s,r,o){this.view===null&&(this.view={enabled:!0,fullWidth:1,fullHeight:1,offsetX:0,offsetY:0,width:1,height:1}),this.view.enabled=!0,this.view.fullWidth=t,this.view.fullHeight=e,this.view.offsetX=n,this.view.offsetY=s,this.view.width=r,this.view.height=o,this.updateProjectionMatrix()}clearViewOffset(){this.view!==null&&(this.view.enabled=!1),this.updateProjectionMatrix()}updateProjectionMatrix(){let t=(this.right-this.left)/(2*this.zoom),e=(this.top-this.bottom)/(2*this.zoom),n=(this.right+this.left)/2,s=(this.top+this.bottom)/2,r=n-t,o=n+t,a=s+e,l=s-e;if(this.view!==null&&this.view.enabled){let c=(this.right-this.left)/this.view.fullWidth/this.zoom,d=(this.top-this.bottom)/this.view.fullHeight/this.zoom;r+=c*this.view.offsetX,o=r+c*this.view.width,a-=d*this.view.offsetY,l=a-d*this.view.height}this.projectionMatrix.makeOrthographic(r,o,a,l,this.near,this.far,this.coordinateSystem,this.reversedDepth),this.projectionMatrixInverse.copy(this.projectionMatrix).invert()}toJSON(t){let e=super.toJSON(t);return e.object.zoom=this.zoom,e.object.left=this.left,e.object.right=this.right,e.object.top=this.top,e.object.bottom=this.bottom,e.object.near=this.near,e.object.far=this.far,this.view!==null&&(e.object.view=Object.assign({},this.view)),e}},bc=class extends Hr{constructor(){super(new kn(-5,5,5,-5,.5,500)),this.isDirectionalLightShadow=!0}},Us=class extends Ds{constructor(t,e){super(t,e),this.isDirectionalLight=!0,this.type="DirectionalLight",this.position.copy(Ue.DEFAULT_UP),this.updateMatrix(),this.target=new Ue,this.shadow=new bc}dispose(){super.dispose(),this.shadow.dispose()}copy(t){return super.copy(t),this.target=t.target.clone(),this.shadow=t.shadow.clone(),this}toJSON(t){let e=super.toJSON(t);return e.object.shadow=this.shadow.toJSON(),e.object.target=this.target.uuid,e}};var Wr=class extends fe{constructor(){super(),this.isInstancedBufferGeometry=!0,this.type="InstancedBufferGeometry",this.instanceCount=1/0}copy(t){return super.copy(t),this.instanceCount=t.instanceCount,this}toJSON(){let t=super.toJSON();return t.instanceCount=this.instanceCount,t.isInstancedBufferGeometry=!0,t}};var us=-90,hs=1,Ea=class extends Ue{constructor(t,e,n){super(),this.type="CubeCamera",this.renderTarget=n,this.coordinateSystem=null,this.activeMipmapLevel=0;let s=new Je(us,hs,t,e);s.layers=this.layers,this.add(s);let r=new Je(us,hs,t,e);r.layers=this.layers,this.add(r);let o=new Je(us,hs,t,e);o.layers=this.layers,this.add(o);let a=new Je(us,hs,t,e);a.layers=this.layers,this.add(a);let l=new Je(us,hs,t,e);l.layers=this.layers,this.add(l);let c=new Je(us,hs,t,e);c.layers=this.layers,this.add(c)}updateCoordinateSystem(){let t=this.coordinateSystem,e=this.children.concat(),[n,s,r,o,a,l]=e;for(let c of e)this.remove(c);if(t===vn)n.up.set(0,1,0),n.lookAt(1,0,0),s.up.set(0,1,0),s.lookAt(-1,0,0),r.up.set(0,0,-1),r.lookAt(0,1,0),o.up.set(0,0,1),o.lookAt(0,-1,0),a.up.set(0,1,0),a.lookAt(0,0,1),l.up.set(0,1,0),l.lookAt(0,0,-1);else if(t===xs)n.up.set(0,-1,0),n.lookAt(-1,0,0),s.up.set(0,-1,0),s.lookAt(1,0,0),r.up.set(0,0,1),r.lookAt(0,1,0),o.up.set(0,0,-1),o.lookAt(0,-1,0),a.up.set(0,-1,0),a.lookAt(0,0,1),l.up.set(0,-1,0),l.lookAt(0,0,-1);else throw new Error("THREE.CubeCamera.updateCoordinateSystem(): Invalid coordinate system: "+t);for(let c of e)this.add(c),c.updateMatrixWorld()}update(t,e){this.parent===null&&this.updateMatrixWorld();let{renderTarget:n,activeMipmapLevel:s}=this;this.coordinateSystem!==t.coordinateSystem&&(this.coordinateSystem=t.coordinateSystem,this.updateCoordinateSystem());let[r,o,a,l,c,d]=this.children,h=t.getRenderTarget(),u=t.getActiveCubeFace(),f=t.getActiveMipmapLevel(),m=t.xr.enabled;t.xr.enabled=!1;let y=n.texture.generateMipmaps;n.texture.generateMipmaps=!1;let g=!1;t.isWebGLRenderer===!0?g=t.state.buffers.depth.getReversed():g=t.reversedDepthBuffer,t.setRenderTarget(n,0,s),g&&t.autoClear===!1&&t.clearDepth(),t.render(e,r),t.setRenderTarget(n,1,s),g&&t.autoClear===!1&&t.clearDepth(),t.render(e,o),t.setRenderTarget(n,2,s),g&&t.autoClear===!1&&t.clearDepth(),t.render(e,a),t.setRenderTarget(n,3,s),g&&t.autoClear===!1&&t.clearDepth(),t.render(e,l),t.setRenderTarget(n,4,s),g&&t.autoClear===!1&&t.clearDepth(),t.render(e,c),n.texture.generateMipmaps=y,t.setRenderTarget(n,5,s),g&&t.autoClear===!1&&t.clearDepth(),t.render(e,d),t.setRenderTarget(h,u,f),t.xr.enabled=m,n.texture.needsPMREMUpdate=!0}},Ta=class extends Je{constructor(t=[]){super(),this.isArrayCamera=!0,this.isMultiViewCamera=!1,this.cameras=t}};var Yc="\\[\\]\\.:\\/",op=new RegExp("["+Yc+"]","g"),$c="[^"+Yc+"]",ap="[^"+Yc.replace("\\.","")+"]",lp=/((?:WC+[\/:])*)/.source.replace("WC",$c),cp=/(WCOD+)?/.source.replace("WCOD",ap),up=/(?:\.(WC+)(?:\[(.+)\])?)?/.source.replace("WC",$c),hp=/\.(WC+)(?:\[(.+)\])?/.source.replace("WC",$c),dp=new RegExp("^"+lp+cp+up+hp+"$"),fp=["material","materials","bones","map"],Mc=class{constructor(t,e,n){let s=n||Me.parseTrackName(e);this._targetGroup=t,this._bindings=t.subscribe_(e,s)}getValue(t,e){this.bind();let n=this._targetGroup.nCachedObjects_,s=this._bindings[n];s!==void 0&&s.getValue(t,e)}setValue(t,e){let n=this._bindings;for(let s=this._targetGroup.nCachedObjects_,r=n.length;s!==r;++s)n[s].setValue(t,e)}bind(){let t=this._bindings;for(let e=this._targetGroup.nCachedObjects_,n=t.length;e!==n;++e)t[e].bind()}unbind(){let t=this._bindings;for(let e=this._targetGroup.nCachedObjects_,n=t.length;e!==n;++e)t[e].unbind()}},Me=class i{constructor(t,e,n){this.path=e,this.parsedPath=n||i.parseTrackName(e),this.node=i.findNode(t,this.parsedPath.nodeName),this.rootNode=t,this.getValue=this._getValue_unbound,this.setValue=this._setValue_unbound}static create(t,e,n){return t&&t.isAnimationObjectGroup?new i.Composite(t,e,n):new i(t,e,n)}static sanitizeNodeName(t){return t.replace(/\s/g,"_").replace(op,"")}static parseTrackName(t){let e=dp.exec(t);if(e===null)throw new Error("THREE.PropertyBinding: Cannot parse trackName: "+t);let n={nodeName:e[2],objectName:e[3],objectIndex:e[4],propertyName:e[5],propertyIndex:e[6]},s=n.nodeName&&n.nodeName.lastIndexOf(".");if(s!==void 0&&s!==-1){let r=n.nodeName.substring(s+1);fp.indexOf(r)!==-1&&(n.nodeName=n.nodeName.substring(0,s),n.objectName=r)}if(n.propertyName===null||n.propertyName.length===0)throw new Error("THREE.PropertyBinding: can not parse propertyName from trackName: "+t);return n}static findNode(t,e){if(e===void 0||e===""||e==="."||e===-1||e===t.name||e===t.uuid)return t;if(t.skeleton){let n=t.skeleton.getBoneByName(e);if(n!==void 0)return n}if(t.children){let n=function(r){for(let o=0;o<r.length;o++){let a=r[o];if(a.name===e||a.uuid===e)return a;let l=n(a.children);if(l)return l}return null},s=n(t.children);if(s)return s}return null}_getValue_unavailable(){}_setValue_unavailable(){}_getValue_direct(t,e){t[e]=this.targetObject[this.propertyName]}_getValue_array(t,e){let n=this.resolvedProperty;for(let s=0,r=n.length;s!==r;++s)t[e++]=n[s]}_getValue_arrayElement(t,e){t[e]=this.resolvedProperty[this.propertyIndex]}_getValue_toArray(t,e){this.resolvedProperty.toArray(t,e)}_setValue_direct(t,e){this.targetObject[this.propertyName]=t[e]}_setValue_direct_setNeedsUpdate(t,e){this.targetObject[this.propertyName]=t[e],this.targetObject.needsUpdate=!0}_setValue_direct_setMatrixWorldNeedsUpdate(t,e){this.targetObject[this.propertyName]=t[e],this.targetObject.matrixWorldNeedsUpdate=!0}_setValue_array(t,e){let n=this.resolvedProperty;for(let s=0,r=n.length;s!==r;++s)n[s]=t[e++]}_setValue_array_setNeedsUpdate(t,e){let n=this.resolvedProperty;for(let s=0,r=n.length;s!==r;++s)n[s]=t[e++];this.targetObject.needsUpdate=!0}_setValue_array_setMatrixWorldNeedsUpdate(t,e){let n=this.resolvedProperty;for(let s=0,r=n.length;s!==r;++s)n[s]=t[e++];this.targetObject.matrixWorldNeedsUpdate=!0}_setValue_arrayElement(t,e){this.resolvedProperty[this.propertyIndex]=t[e]}_setValue_arrayElement_setNeedsUpdate(t,e){this.resolvedProperty[this.propertyIndex]=t[e],this.targetObject.needsUpdate=!0}_setValue_arrayElement_setMatrixWorldNeedsUpdate(t,e){this.resolvedProperty[this.propertyIndex]=t[e],this.targetObject.matrixWorldNeedsUpdate=!0}_setValue_fromArray(t,e){this.resolvedProperty.fromArray(t,e)}_setValue_fromArray_setNeedsUpdate(t,e){this.resolvedProperty.fromArray(t,e),this.targetObject.needsUpdate=!0}_setValue_fromArray_setMatrixWorldNeedsUpdate(t,e){this.resolvedProperty.fromArray(t,e),this.targetObject.matrixWorldNeedsUpdate=!0}_getValue_unbound(t,e){this.bind(),this.getValue(t,e)}_setValue_unbound(t,e){this.bind(),this.setValue(t,e)}bind(){let t=this.node,e=this.parsedPath,n=e.objectName,s=e.propertyName,r=e.propertyIndex;if(t||(t=i.findNode(this.rootNode,e.nodeName),this.node=t),this.getValue=this._getValue_unavailable,this.setValue=this._setValue_unavailable,!t){Yt("PropertyBinding: No target node found for track: "+this.path+".");return}if(n){let c=e.objectIndex;switch(n){case"materials":if(!t.material){$t("PropertyBinding: Can not bind to material as node does not have a material.",this);return}if(!t.material.materials){$t("PropertyBinding: Can not bind to material.materials as node.material does not have a materials array.",this);return}t=t.material.materials;break;case"bones":if(!t.skeleton){$t("PropertyBinding: Can not bind to bones as node does not have a skeleton.",this);return}t=t.skeleton.bones;for(let d=0;d<t.length;d++)if(t[d].name===c){c=d;break}break;case"map":if("map"in t){t=t.map;break}if(!t.material){$t("PropertyBinding: Can not bind to material as node does not have a material.",this);return}if(!t.material.map){$t("PropertyBinding: Can not bind to material.map as node.material does not have a map.",this);return}t=t.material.map;break;default:if(t[n]===void 0){$t("PropertyBinding: Can not bind to objectName of node undefined.",this);return}t=t[n]}if(c!==void 0){if(t[c]===void 0){$t("PropertyBinding: Trying to bind to objectIndex of objectName, but is undefined.",this,t);return}t=t[c]}}let o=t[s];if(o===void 0){let c=e.nodeName;$t("PropertyBinding: Trying to update property for track: "+c+"."+s+" but it wasn't found.",t);return}let a=this.Versioning.None;this.targetObject=t,t.isMaterial===!0?a=this.Versioning.NeedsUpdate:t.isObject3D===!0&&(a=this.Versioning.MatrixWorldNeedsUpdate);let l=this.BindingType.Direct;if(r!==void 0){if(s==="morphTargetInfluences"){if(!t.geometry){$t("PropertyBinding: Can not bind to morphTargetInfluences because node does not have a geometry.",this);return}if(!t.geometry.morphAttributes){$t("PropertyBinding: Can not bind to morphTargetInfluences because node does not have a geometry.morphAttributes.",this);return}t.morphTargetDictionary[r]!==void 0&&(r=t.morphTargetDictionary[r])}l=this.BindingType.ArrayElement,this.resolvedProperty=o,this.propertyIndex=r}else o.fromArray!==void 0&&o.toArray!==void 0?(l=this.BindingType.HasFromToArray,this.resolvedProperty=o):Array.isArray(o)?(l=this.BindingType.EntireArray,this.resolvedProperty=o):this.propertyName=s;this.getValue=this.GetterByBindingType[l],this.setValue=this.SetterByBindingTypeAndVersioning[l][a]}unbind(){this.node=null,this.getValue=this._getValue_unbound,this.setValue=this._setValue_unbound}};Me.Composite=Mc;Me.prototype.BindingType={Direct:0,EntireArray:1,ArrayElement:2,HasFromToArray:3};Me.prototype.Versioning={None:0,NeedsUpdate:1,MatrixWorldNeedsUpdate:2};Me.prototype.GetterByBindingType=[Me.prototype._getValue_direct,Me.prototype._getValue_array,Me.prototype._getValue_arrayElement,Me.prototype._getValue_toArray];Me.prototype.SetterByBindingTypeAndVersioning=[[Me.prototype._setValue_direct,Me.prototype._setValue_direct_setNeedsUpdate,Me.prototype._setValue_direct_setMatrixWorldNeedsUpdate],[Me.prototype._setValue_array,Me.prototype._setValue_array_setNeedsUpdate,Me.prototype._setValue_array_setMatrixWorldNeedsUpdate],[Me.prototype._setValue_arrayElement,Me.prototype._setValue_arrayElement_setNeedsUpdate,Me.prototype._setValue_arrayElement_setMatrixWorldNeedsUpdate],[Me.prototype._setValue_fromArray,Me.prototype._setValue_fromArray_setNeedsUpdate,Me.prototype._setValue_fromArray_setMatrixWorldNeedsUpdate]];var ry=new Float32Array(1);var vi=class extends Ss{constructor(t,e,n=1){super(t,e),this.isInstancedInterleavedBuffer=!0,this.meshPerAttribute=n}copy(t){return super.copy(t),this.meshPerAttribute=t.meshPerAttribute,this}clone(t){let e=super.clone(t);return e.meshPerAttribute=this.meshPerAttribute,e}toJSON(t){let e=super.toJSON(t);return e.isInstancedInterleavedBuffer=!0,e.meshPerAttribute=this.meshPerAttribute,e}};var Sc=class i{static{i.prototype.isMatrix2=!0}constructor(t,e,n,s){this.elements=[1,0,0,1],t!==void 0&&this.set(t,e,n,s)}identity(){return this.set(1,0,0,1),this}fromArray(t,e=0){for(let n=0;n<4;n++)this.elements[n]=t[n+e];return this}set(t,e,n,s){let r=this.elements;return r[0]=t,r[2]=e,r[1]=n,r[3]=s,this}};var bu=new I,Vo=new I,ds=new I,fs=new I,hc=new I,pp=new I,mp=new I,Xr=class{constructor(t=new I,e=new I){this.start=t,this.end=e}set(t,e){return this.start.copy(t),this.end.copy(e),this}copy(t){return this.start.copy(t.start),this.end.copy(t.end),this}getCenter(t){return t.addVectors(this.start,this.end).multiplyScalar(.5)}delta(t){return t.subVectors(this.end,this.start)}distanceSq(){return this.start.distanceToSquared(this.end)}distance(){return this.start.distanceTo(this.end)}at(t,e){return this.delta(e).multiplyScalar(t).add(this.start)}closestPointToPointParameter(t,e){bu.subVectors(t,this.start),Vo.subVectors(this.end,this.start);let n=Vo.dot(Vo);if(n===0)return 0;let r=Vo.dot(bu)/n;return e&&(r=Jt(r,0,1)),r}closestPointToPoint(t,e,n){let s=this.closestPointToPointParameter(t,e);return this.delta(n).multiplyScalar(s).add(this.start)}distanceSqToLine3(t,e=pp,n=mp){let s=10000000000000001e-32,r,o,a=this.start,l=t.start,c=this.end,d=t.end;ds.subVectors(c,a),fs.subVectors(d,l),hc.subVectors(a,l);let h=ds.dot(ds),u=fs.dot(fs),f=fs.dot(hc);if(h<=s&&u<=s)return e.copy(a),n.copy(l),e.sub(n),e.dot(e);if(h<=s)r=0,o=f/u,o=Jt(o,0,1);else{let m=ds.dot(hc);if(u<=s)o=0,r=Jt(-m/h,0,1);else{let y=ds.dot(fs),g=h*u-y*y;g!==0?r=Jt((y*f-m*u)/g,0,1):r=0,o=(y*r+f)/u,o<0?(o=0,r=Jt(-m/h,0,1)):o>1&&(o=1,r=Jt((y-m)/h,0,1))}}return e.copy(a).addScaledVector(ds,r),n.copy(l).addScaledVector(fs,o),e.distanceToSquared(n)}applyMatrix4(t){return this.start.applyMatrix4(t),this.end.applyMatrix4(t),this}equals(t){return t.start.equals(this.start)&&t.end.equals(this.end)}clone(){return new this.constructor().copy(this)}};function Zc(i,t,e,n){let s=gp(n);switch(e){case zc:return i*t;case Hc:return i*t/s.components*s.byteLength;case Da:return i*t/s.components*s.byteLength;case wi:return i*t*2/s.components*s.byteLength;case Ua:return i*t*2/s.components*s.byteLength;case kc:return i*t*3/s.components*s.byteLength;case pn:return i*t*4/s.components*s.byteLength;case Na:return i*t*4/s.components*s.byteLength;case Kr:case jr:return Math.floor((i+3)/4)*Math.floor((t+3)/4)*8;case Qr:case to:return Math.floor((i+3)/4)*Math.floor((t+3)/4)*16;case Ba:case za:return Math.max(i,16)*Math.max(t,8)/4;case Fa:case Oa:return Math.max(i,8)*Math.max(t,8)/2;case ka:case Ha:case Ga:case Wa:return Math.floor((i+3)/4)*Math.floor((t+3)/4)*8;case Va:case eo:case Xa:return Math.floor((i+3)/4)*Math.floor((t+3)/4)*16;case qa:return Math.floor((i+3)/4)*Math.floor((t+3)/4)*16;case Ya:return Math.floor((i+4)/5)*Math.floor((t+3)/4)*16;case $a:return Math.floor((i+4)/5)*Math.floor((t+4)/5)*16;case Za:return Math.floor((i+5)/6)*Math.floor((t+4)/5)*16;case Ja:return Math.floor((i+5)/6)*Math.floor((t+5)/6)*16;case Ka:return Math.floor((i+7)/8)*Math.floor((t+4)/5)*16;case ja:return Math.floor((i+7)/8)*Math.floor((t+5)/6)*16;case Qa:return Math.floor((i+7)/8)*Math.floor((t+7)/8)*16;case tl:return Math.floor((i+9)/10)*Math.floor((t+4)/5)*16;case el:return Math.floor((i+9)/10)*Math.floor((t+5)/6)*16;case nl:return Math.floor((i+9)/10)*Math.floor((t+7)/8)*16;case il:return Math.floor((i+9)/10)*Math.floor((t+9)/10)*16;case sl:return Math.floor((i+11)/12)*Math.floor((t+9)/10)*16;case rl:return Math.floor((i+11)/12)*Math.floor((t+11)/12)*16;case ol:case al:case ll:return Math.ceil(i/4)*Math.ceil(t/4)*16;case cl:case ul:return Math.ceil(i/4)*Math.ceil(t/4)*8;case no:case hl:return Math.ceil(i/4)*Math.ceil(t/4)*16}throw new Error(`Unable to determine texture byte length for ${e} format.`)}function gp(i){switch(i){case en:case Nc:return{byteLength:1,components:1};case Os:case Fc:case Be:return{byteLength:2,components:1};case Pa:case La:return{byteLength:2,components:4};case Sn:case Ia:case wn:return{byteLength:4,components:1};case Bc:case Oc:return{byteLength:4,components:3}}throw new Error(`THREE.TextureUtils: Unknown texture type ${i}.`)}typeof __THREE_DEVTOOLS__<"u"&&__THREE_DEVTOOLS__.dispatchEvent(new CustomEvent("register",{detail:{revision:"186"}}));typeof window<"u"&&(window.__THREE__?Yt("WARNING: Multiple instances of Three.js being imported."):window.__THREE__="186");function Ph(){let i=null,t=!1,e=null,n=null;function s(r,o){n=i.requestAnimationFrame(s),e(r,o)}return{start:function(){t!==!0&&e!==null&&i!==null&&(n=i.requestAnimationFrame(s),t=!0)},stop:function(){i!==null&&i.cancelAnimationFrame(n),t=!1},setAnimationLoop:function(r){e=r},setContext:function(r){i=r}}}function Mp(i){let t=new WeakMap;function e(a,l){let c=a.array,d=a.usage,h=c.byteLength,u=i.createBuffer();i.bindBuffer(l,u),i.bufferData(l,c,d),a.onUploadCallback();let f;if(c instanceof Float32Array)f=i.FLOAT;else if(typeof Float16Array<"u"&&c instanceof Float16Array)f=i.HALF_FLOAT;else if(c instanceof Uint16Array)a.isFloat16BufferAttribute?f=i.HALF_FLOAT:f=i.UNSIGNED_SHORT;else if(c instanceof Int16Array)f=i.SHORT;else if(c instanceof Uint32Array)f=i.UNSIGNED_INT;else if(c instanceof Int32Array)f=i.INT;else if(c instanceof Int8Array)f=i.BYTE;else if(c instanceof Uint8Array)f=i.UNSIGNED_BYTE;else if(c instanceof Uint8ClampedArray)f=i.UNSIGNED_BYTE;else throw new Error("THREE.WebGLAttributes: Unsupported buffer data format: "+c);return{buffer:u,type:f,bytesPerElement:c.BYTES_PER_ELEMENT,version:a.version,size:h}}function n(a,l,c){let d=l.array,h=l.updateRanges;if(i.bindBuffer(c,a),h.length===0)i.bufferSubData(c,0,d);else{h.sort((f,m)=>f.start-m.start);let u=0;for(let f=1;f<h.length;f++){let m=h[u],y=h[f];y.start<=m.start+m.count+1?m.count=Math.max(m.count,y.start+y.count-m.start):(++u,h[u]=y)}h.length=u+1;for(let f=0,m=h.length;f<m;f++){let y=h[f];i.bufferSubData(c,y.start*d.BYTES_PER_ELEMENT,d,y.start,y.count)}l.clearUpdateRanges()}l.onUploadCallback()}function s(a){return a.isInterleavedBufferAttribute&&(a=a.data),t.get(a)}function r(a){a.isInterleavedBufferAttribute&&(a=a.data);let l=t.get(a);l&&(i.deleteBuffer(l.buffer),t.delete(a))}function o(a,l){if(a.isInterleavedBufferAttribute&&(a=a.data),a.isGLBufferAttribute){let d=t.get(a);(!d||d.version<a.version)&&t.set(a,{buffer:a.buffer,type:a.type,bytesPerElement:a.elementSize,version:a.version});return}let c=t.get(a);if(c===void 0)t.set(a,e(a,l));else if(c.version<a.version){if(c.size!==a.array.byteLength)throw new Error("THREE.WebGLAttributes: The size of the buffer attribute's array buffer does not match the original size. Resizing buffer attributes is not supported.");n(c.buffer,a,l),c.version=a.version}}return{get:s,remove:r,update:o}}var Sp=`#ifdef USE_ALPHAHASH
	if ( diffuseColor.a < getAlphaHashThreshold( vPosition ) ) discard;
#endif`,wp=`#ifdef USE_ALPHAHASH
	const float ALPHA_HASH_SCALE = 0.05;
	float hash2D( vec2 value ) {
		return fract( 1.0e4 * sin( 17.0 * value.x + 0.1 * value.y ) * ( 0.1 + abs( sin( 13.0 * value.y + value.x ) ) ) );
	}
	float hash3D( vec3 value ) {
		return hash2D( vec2( hash2D( value.xy ), value.z ) );
	}
	float getAlphaHashThreshold( vec3 position ) {
		float maxDeriv = max(
			length( dFdx( position.xyz ) ),
			length( dFdy( position.xyz ) )
		);
		float pixScale = 1.0 / ( ALPHA_HASH_SCALE * maxDeriv );
		vec2 pixScales = vec2(
			exp2( floor( log2( pixScale ) ) ),
			exp2( ceil( log2( pixScale ) ) )
		);
		vec2 alpha = vec2(
			hash3D( floor( pixScales.x * position.xyz ) ),
			hash3D( floor( pixScales.y * position.xyz ) )
		);
		float lerpFactor = fract( log2( pixScale ) );
		float x = ( 1.0 - lerpFactor ) * alpha.x + lerpFactor * alpha.y;
		float a = min( lerpFactor, 1.0 - lerpFactor );
		vec3 cases = vec3(
			x * x / ( 2.0 * a * ( 1.0 - a ) ),
			( x - 0.5 * a ) / ( 1.0 - a ),
			1.0 - ( ( 1.0 - x ) * ( 1.0 - x ) / ( 2.0 * a * ( 1.0 - a ) ) )
		);
		float threshold = ( x < ( 1.0 - a ) )
			? ( ( x < a ) ? cases.x : cases.y )
			: cases.z;
		return clamp( threshold , 1.0e-6, 1.0 );
	}
#endif`,Ep=`#ifdef USE_ALPHAMAP
	diffuseColor.a *= texture2D( alphaMap, vAlphaMapUv ).g;
#endif`,Tp=`#ifdef USE_ALPHAMAP
	uniform sampler2D alphaMap;
#endif`,Ap=`#ifdef USE_ALPHATEST
	#ifdef ALPHA_TO_COVERAGE
	diffuseColor.a = smoothstep( alphaTest, alphaTest + fwidth( diffuseColor.a ), diffuseColor.a );
	if ( diffuseColor.a == 0.0 ) discard;
	#else
	if ( diffuseColor.a < alphaTest ) discard;
	#endif
#endif`,Rp=`#ifdef USE_ALPHATEST
	uniform float alphaTest;
#endif`,Cp=`#ifdef USE_AOMAP
	float ambientOcclusion = ( texture2D( aoMap, vAoMapUv ).r - 1.0 ) * aoMapIntensity + 1.0;
	reflectedLight.indirectDiffuse *= ambientOcclusion;
	#if defined( USE_CLEARCOAT ) 
		clearcoatSpecularIndirect *= ambientOcclusion;
	#endif
	#if defined( USE_SHEEN ) 
		sheenSpecularIndirect *= ambientOcclusion;
	#endif
	#if defined( USE_ENVMAP ) && defined( STANDARD )
		float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
		reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
	#endif
#endif`,Ip=`#ifdef USE_AOMAP
	uniform sampler2D aoMap;
	uniform float aoMapIntensity;
#endif`,Pp=`#ifdef USE_BATCHING
	#if ! defined( GL_ANGLE_multi_draw )
	#define gl_DrawID _gl_DrawID
	uniform int _gl_DrawID;
	#endif
	uniform highp sampler2D batchingTexture;
	uniform highp usampler2D batchingIdTexture;
	mat4 getBatchingMatrix( const in float i ) {
		int size = textureSize( batchingTexture, 0 ).x;
		int j = int( i ) * 4;
		int x = j % size;
		int y = j / size;
		vec4 v1 = texelFetch( batchingTexture, ivec2( x, y ), 0 );
		vec4 v2 = texelFetch( batchingTexture, ivec2( x + 1, y ), 0 );
		vec4 v3 = texelFetch( batchingTexture, ivec2( x + 2, y ), 0 );
		vec4 v4 = texelFetch( batchingTexture, ivec2( x + 3, y ), 0 );
		return mat4( v1, v2, v3, v4 );
	}
	float getIndirectIndex( const in int i ) {
		int size = textureSize( batchingIdTexture, 0 ).x;
		int x = i % size;
		int y = i / size;
		return float( texelFetch( batchingIdTexture, ivec2( x, y ), 0 ).r );
	}
#endif
#ifdef USE_BATCHING_COLOR
	uniform sampler2D batchingColorTexture;
	vec4 getBatchingColor( const in float i ) {
		int size = textureSize( batchingColorTexture, 0 ).x;
		int j = int( i );
		int x = j % size;
		int y = j / size;
		return texelFetch( batchingColorTexture, ivec2( x, y ), 0 );
	}
#endif`,Lp=`#ifdef USE_BATCHING
	mat4 batchingMatrix = getBatchingMatrix( getIndirectIndex( gl_DrawID ) );
#endif`,Dp=`vec3 transformed = vec3( position );
#ifdef USE_ALPHAHASH
	vPosition = vec3( position );
#endif`,Up=`vec3 objectNormal = vec3( normal );
#ifdef USE_TANGENT
	vec3 objectTangent = vec3( tangent.xyz );
#endif`,Np=`float G_BlinnPhong_Implicit( ) {
	return 0.25;
}
float D_BlinnPhong( const in float shininess, const in float dotNH ) {
	return RECIPROCAL_PI * ( shininess * 0.5 + 1.0 ) * pow( dotNH, shininess );
}
vec3 BRDF_BlinnPhong( const in vec3 lightDir, const in vec3 viewDir, const in vec3 normal, const in vec3 specularColor, const in float shininess ) {
	vec3 halfDir = normalize( lightDir + viewDir );
	float dotNH = saturate( dot( normal, halfDir ) );
	float dotVH = saturate( dot( viewDir, halfDir ) );
	vec3 F = F_Schlick( specularColor, 1.0, dotVH );
	float G = G_BlinnPhong_Implicit( );
	float D = D_BlinnPhong( shininess, dotNH );
	return F * ( G * D );
} // validated`,Fp=`#ifdef USE_IRIDESCENCE
	const mat3 XYZ_TO_REC709 = mat3(
		 3.2404542, -0.9692660,  0.0556434,
		-1.5371385,  1.8760108, -0.2040259,
		-0.4985314,  0.0415560,  1.0572252
	);
	vec3 Fresnel0ToIor( vec3 fresnel0 ) {
		vec3 sqrtF0 = sqrt( fresnel0 );
		return ( vec3( 1.0 ) + sqrtF0 ) / ( vec3( 1.0 ) - sqrtF0 );
	}
	vec3 IorToFresnel0( vec3 transmittedIor, float incidentIor ) {
		return pow2( ( transmittedIor - vec3( incidentIor ) ) / ( transmittedIor + vec3( incidentIor ) ) );
	}
	float IorToFresnel0( float transmittedIor, float incidentIor ) {
		return pow2( ( transmittedIor - incidentIor ) / ( transmittedIor + incidentIor ));
	}
	vec3 evalSensitivity( float OPD, vec3 shift ) {
		float phase = 2.0 * PI * OPD * 1.0e-9;
		vec3 val = vec3( 5.4856e-13, 4.4201e-13, 5.2481e-13 );
		vec3 pos = vec3( 1.6810e+06, 1.7953e+06, 2.2084e+06 );
		vec3 var = vec3( 4.3278e+09, 9.3046e+09, 6.6121e+09 );
		vec3 xyz = val * sqrt( 2.0 * PI * var ) * cos( pos * phase + shift ) * exp( - pow2( phase ) * var );
		xyz.x += 9.7470e-14 * sqrt( 2.0 * PI * 4.5282e+09 ) * cos( 2.2399e+06 * phase + shift[ 0 ] ) * exp( - 4.5282e+09 * pow2( phase ) );
		xyz /= 1.0685e-7;
		vec3 rgb = XYZ_TO_REC709 * xyz;
		return rgb;
	}
	vec3 evalIridescence( float outsideIOR, float eta2, float cosTheta1, float thinFilmThickness, vec3 baseF0 ) {
		vec3 I;
		float iridescenceIOR = mix( outsideIOR, eta2, smoothstep( 0.0, 0.03, thinFilmThickness ) );
		float sinTheta2Sq = pow2( outsideIOR / iridescenceIOR ) * ( 1.0 - pow2( cosTheta1 ) );
		float cosTheta2Sq = 1.0 - sinTheta2Sq;
		if ( cosTheta2Sq < 0.0 ) {
			return vec3( 1.0 );
		}
		float cosTheta2 = sqrt( cosTheta2Sq );
		float R0 = IorToFresnel0( iridescenceIOR, outsideIOR );
		float R12 = F_Schlick( R0, 1.0, cosTheta1 );
		float T121 = 1.0 - R12;
		float phi12 = 0.0;
		if ( iridescenceIOR < outsideIOR ) phi12 = PI;
		float phi21 = PI - phi12;
		vec3 baseIOR = Fresnel0ToIor( clamp( baseF0, 0.0, 0.9999 ) );		vec3 R1 = IorToFresnel0( baseIOR, iridescenceIOR );
		vec3 R23 = F_Schlick( R1, 1.0, cosTheta2 );
		vec3 phi23 = vec3( 0.0 );
		if ( baseIOR[ 0 ] < iridescenceIOR ) phi23[ 0 ] = PI;
		if ( baseIOR[ 1 ] < iridescenceIOR ) phi23[ 1 ] = PI;
		if ( baseIOR[ 2 ] < iridescenceIOR ) phi23[ 2 ] = PI;
		float OPD = 2.0 * iridescenceIOR * thinFilmThickness * cosTheta2;
		vec3 phi = vec3( phi21 ) + phi23;
		vec3 R123 = clamp( R12 * R23, 1e-5, 0.9999 );
		vec3 r123 = sqrt( R123 );
		vec3 Rs = pow2( T121 ) * R23 / ( vec3( 1.0 ) - R123 );
		vec3 C0 = R12 + Rs;
		I = C0;
		vec3 Cm = Rs - T121;
		for ( int m = 1; m <= 2; ++ m ) {
			Cm *= r123;
			vec3 Sm = 2.0 * evalSensitivity( float( m ) * OPD, float( m ) * phi );
			I += Cm * Sm;
		}
		return max( I, vec3( 0.0 ) );
	}
#endif`,Bp=`#ifdef USE_BUMPMAP
	uniform sampler2D bumpMap;
	uniform float bumpScale;
	vec2 dHdxy_fwd() {
		vec2 dSTdx = dFdx( vBumpMapUv );
		vec2 dSTdy = dFdy( vBumpMapUv );
		float Hll = bumpScale * texture2D( bumpMap, vBumpMapUv ).x;
		float dBx = bumpScale * texture2D( bumpMap, vBumpMapUv + dSTdx ).x - Hll;
		float dBy = bumpScale * texture2D( bumpMap, vBumpMapUv + dSTdy ).x - Hll;
		return vec2( dBx, dBy );
	}
	vec3 perturbNormalArb( vec3 surf_pos, vec3 surf_norm, vec2 dHdxy, float faceDirection ) {
		vec3 vSigmaX = normalize( dFdx( surf_pos.xyz ) );
		vec3 vSigmaY = normalize( dFdy( surf_pos.xyz ) );
		vec3 vN = surf_norm;
		vec3 R1 = cross( vSigmaY, vN );
		vec3 R2 = cross( vN, vSigmaX );
		float fDet = dot( vSigmaX, R1 ) * faceDirection;
		vec3 vGrad = sign( fDet ) * ( dHdxy.x * R1 + dHdxy.y * R2 );
		return normalize( abs( fDet ) * surf_norm - vGrad );
	}
#endif`,Op=`#if NUM_CLIPPING_PLANES > 0
	vec4 plane;
	#ifdef ALPHA_TO_COVERAGE
		float distanceToPlane, distanceGradient;
		float clipOpacity = 1.0;
		#pragma unroll_loop_start
		for ( int i = 0; i < UNION_CLIPPING_PLANES; i ++ ) {
			plane = clippingPlanes[ i ];
			distanceToPlane = - dot( vClipPosition, plane.xyz ) + plane.w;
			distanceGradient = fwidth( distanceToPlane ) / 2.0;
			clipOpacity *= smoothstep( - distanceGradient, distanceGradient, distanceToPlane );
			if ( clipOpacity == 0.0 ) discard;
		}
		#pragma unroll_loop_end
		#if UNION_CLIPPING_PLANES < NUM_CLIPPING_PLANES
			float unionClipOpacity = 1.0;
			#pragma unroll_loop_start
			for ( int i = UNION_CLIPPING_PLANES; i < NUM_CLIPPING_PLANES; i ++ ) {
				plane = clippingPlanes[ i ];
				distanceToPlane = - dot( vClipPosition, plane.xyz ) + plane.w;
				distanceGradient = fwidth( distanceToPlane ) / 2.0;
				unionClipOpacity *= 1.0 - smoothstep( - distanceGradient, distanceGradient, distanceToPlane );
			}
			#pragma unroll_loop_end
			clipOpacity *= 1.0 - unionClipOpacity;
		#endif
		diffuseColor.a *= clipOpacity;
		if ( diffuseColor.a == 0.0 ) discard;
	#else
		#pragma unroll_loop_start
		for ( int i = 0; i < UNION_CLIPPING_PLANES; i ++ ) {
			plane = clippingPlanes[ i ];
			if ( dot( vClipPosition, plane.xyz ) > plane.w ) discard;
		}
		#pragma unroll_loop_end
		#if UNION_CLIPPING_PLANES < NUM_CLIPPING_PLANES
			bool clipped = true;
			#pragma unroll_loop_start
			for ( int i = UNION_CLIPPING_PLANES; i < NUM_CLIPPING_PLANES; i ++ ) {
				plane = clippingPlanes[ i ];
				clipped = ( dot( vClipPosition, plane.xyz ) > plane.w ) && clipped;
			}
			#pragma unroll_loop_end
			if ( clipped ) discard;
		#endif
	#endif
#endif`,zp=`#if NUM_CLIPPING_PLANES > 0
	varying vec3 vClipPosition;
	uniform vec4 clippingPlanes[ NUM_CLIPPING_PLANES ];
#endif`,kp=`#if NUM_CLIPPING_PLANES > 0
	varying vec3 vClipPosition;
#endif`,Hp=`#if NUM_CLIPPING_PLANES > 0
	vClipPosition = - mvPosition.xyz;
#endif`,Vp=`#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
	diffuseColor *= vColor;
#endif`,Gp=`#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
	varying vec4 vColor;
#endif`,Wp=`#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
	varying vec4 vColor;
#endif`,Xp=`#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
	vColor = vec4( 1.0 );
#endif
#ifdef USE_COLOR_ALPHA
	vColor *= color;
#elif defined( USE_COLOR )
	vColor.rgb *= color;
#endif
#ifdef USE_INSTANCING_COLOR
	vColor.rgb *= instanceColor.rgb;
#endif
#ifdef USE_BATCHING_COLOR
	vColor *= getBatchingColor( getIndirectIndex( gl_DrawID ) );
#endif`,qp=`#define PI 3.141592653589793
#define PI2 6.283185307179586
#define PI_HALF 1.5707963267948966
#define RECIPROCAL_PI 0.3183098861837907
#define RECIPROCAL_PI2 0.15915494309189535
#define EPSILON 1e-6
#ifndef saturate
#define saturate( a ) clamp( a, 0.0, 1.0 )
#endif
#define whiteComplement( a ) ( 1.0 - saturate( a ) )
float pow2( const in float x ) { return x*x; }
vec3 pow2( const in vec3 x ) { return x*x; }
float pow3( const in float x ) { return x*x*x; }
float pow4( const in float x ) { float x2 = x*x; return x2*x2; }
float max3( const in vec3 v ) { return max( max( v.x, v.y ), v.z ); }
float average( const in vec3 v ) { return dot( v, vec3( 0.3333333 ) ); }
highp float rand( const in vec2 uv ) {
	const highp float a = 12.9898, b = 78.233, c = 43758.5453;
	highp float dt = dot( uv.xy, vec2( a,b ) ), sn = mod( dt, PI );
	return fract( sin( sn ) * c );
}
#ifdef HIGH_PRECISION
	float precisionSafeLength( vec3 v ) { return length( v ); }
#else
	float precisionSafeLength( vec3 v ) {
		float maxComponent = max3( abs( v ) );
		return length( v / maxComponent ) * maxComponent;
	}
#endif
struct IncidentLight {
	vec3 color;
	vec3 direction;
	bool visible;
};
struct ReflectedLight {
	vec3 directDiffuse;
	vec3 directSpecular;
	vec3 indirectDiffuse;
	vec3 indirectSpecular;
};
#ifdef USE_ALPHAHASH
	varying vec3 vPosition;
#endif
vec3 transformDirection( in vec3 dir, in mat4 matrix ) {
	return normalize( ( matrix * vec4( dir, 0.0 ) ).xyz );
}
#define inverseTransformDirection transformDirectionByInverseViewMatrix
vec3 transformNormalByInverseViewMatrix( in vec3 normal, in mat4 viewMatrix ) {
	return normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
}
vec3 transformDirectionByInverseViewMatrix( in vec3 dir, in mat4 viewMatrix ) {
	return normalize( ( vec4( dir, 0.0 ) * viewMatrix ).xyz );
}
bool isPerspectiveMatrix( mat4 m ) {
	return m[ 2 ][ 3 ] == - 1.0;
}
vec2 equirectUv( in vec3 dir ) {
	float u = atan( dir.z, dir.x ) * RECIPROCAL_PI2 + 0.5;
	float v = asin( clamp( dir.y, - 1.0, 1.0 ) ) * RECIPROCAL_PI + 0.5;
	return vec2( u, v );
}
vec3 BRDF_Lambert( const in vec3 diffuseColor ) {
	return RECIPROCAL_PI * diffuseColor;
}
vec3 F_Schlick( const in vec3 f0, const in float f90, const in float dotVH ) {
	float fresnel = exp2( ( - 5.55473 * dotVH - 6.98316 ) * dotVH );
	return f0 * ( 1.0 - fresnel ) + ( f90 * fresnel );
}
float F_Schlick( const in float f0, const in float f90, const in float dotVH ) {
	float fresnel = exp2( ( - 5.55473 * dotVH - 6.98316 ) * dotVH );
	return f0 * ( 1.0 - fresnel ) + ( f90 * fresnel );
} // validated`,Yp=`#ifdef ENVMAP_TYPE_CUBE_UV
	#define cubeUV_minMipLevel 4.0
	#define cubeUV_minTileSize 16.0
	float getFace( vec3 direction ) {
		vec3 absDirection = abs( direction );
		float face = - 1.0;
		if ( absDirection.x > absDirection.z ) {
			if ( absDirection.x > absDirection.y )
				face = direction.x > 0.0 ? 0.0 : 3.0;
			else
				face = direction.y > 0.0 ? 1.0 : 4.0;
		} else {
			if ( absDirection.z > absDirection.y )
				face = direction.z > 0.0 ? 2.0 : 5.0;
			else
				face = direction.y > 0.0 ? 1.0 : 4.0;
		}
		return face;
	}
	vec2 getUV( vec3 direction, float face ) {
		vec2 uv;
		if ( face == 0.0 ) {
			uv = vec2( direction.z, direction.y ) / abs( direction.x );
		} else if ( face == 1.0 ) {
			uv = vec2( - direction.x, - direction.z ) / abs( direction.y );
		} else if ( face == 2.0 ) {
			uv = vec2( - direction.x, direction.y ) / abs( direction.z );
		} else if ( face == 3.0 ) {
			uv = vec2( - direction.z, direction.y ) / abs( direction.x );
		} else if ( face == 4.0 ) {
			uv = vec2( - direction.x, direction.z ) / abs( direction.y );
		} else {
			uv = vec2( direction.x, direction.y ) / abs( direction.z );
		}
		return 0.5 * ( uv + 1.0 );
	}
	vec3 bilinearCubeUV( sampler2D envMap, vec3 direction, float mipInt ) {
		float face = getFace( direction );
		float filterInt = max( cubeUV_minMipLevel - mipInt, 0.0 );
		mipInt = max( mipInt, cubeUV_minMipLevel );
		float faceSize = exp2( mipInt );
		highp vec2 uv = getUV( direction, face ) * ( faceSize - 2.0 ) + 1.0;
		if ( face > 2.0 ) {
			uv.y += faceSize;
			face -= 3.0;
		}
		uv.x += face * faceSize;
		uv.x += filterInt * 3.0 * cubeUV_minTileSize;
		uv.y += 4.0 * ( exp2( CUBEUV_MAX_MIP ) - faceSize );
		uv.x *= CUBEUV_TEXEL_WIDTH;
		uv.y *= CUBEUV_TEXEL_HEIGHT;
		#ifdef texture2DGradEXT
			return texture2DGradEXT( envMap, uv, vec2( 0.0 ), vec2( 0.0 ) ).rgb;
		#else
			return texture2D( envMap, uv ).rgb;
		#endif
	}
	#define cubeUV_r0 1.0
	#define cubeUV_m0 - 2.0
	#define cubeUV_r1 0.8
	#define cubeUV_m1 - 1.0
	#define cubeUV_r4 0.4
	#define cubeUV_m4 2.0
	#define cubeUV_r5 0.305
	#define cubeUV_m5 3.0
	#define cubeUV_r6 0.21
	#define cubeUV_m6 4.0
	float roughnessToMip( float roughness ) {
		float mip = 0.0;
		if ( roughness >= cubeUV_r1 ) {
			mip = ( cubeUV_r0 - roughness ) * ( cubeUV_m1 - cubeUV_m0 ) / ( cubeUV_r0 - cubeUV_r1 ) + cubeUV_m0;
		} else if ( roughness >= cubeUV_r4 ) {
			mip = ( cubeUV_r1 - roughness ) * ( cubeUV_m4 - cubeUV_m1 ) / ( cubeUV_r1 - cubeUV_r4 ) + cubeUV_m1;
		} else if ( roughness >= cubeUV_r5 ) {
			mip = ( cubeUV_r4 - roughness ) * ( cubeUV_m5 - cubeUV_m4 ) / ( cubeUV_r4 - cubeUV_r5 ) + cubeUV_m4;
		} else if ( roughness >= cubeUV_r6 ) {
			mip = ( cubeUV_r5 - roughness ) * ( cubeUV_m6 - cubeUV_m5 ) / ( cubeUV_r5 - cubeUV_r6 ) + cubeUV_m5;
		} else {
			mip = - 2.0 * log2( 1.16 * roughness );		}
		return mip;
	}
	vec4 textureCubeUV( sampler2D envMap, vec3 sampleDir, float roughness ) {
		float mip = clamp( roughnessToMip( roughness ), cubeUV_m0, CUBEUV_MAX_MIP );
		float mipF = fract( mip );
		float mipInt = floor( mip );
		vec3 color0 = bilinearCubeUV( envMap, sampleDir, mipInt );
		if ( mipF == 0.0 ) {
			return vec4( color0, 1.0 );
		} else {
			vec3 color1 = bilinearCubeUV( envMap, sampleDir, mipInt + 1.0 );
			return vec4( mix( color0, color1, mipF ), 1.0 );
		}
	}
#endif`,$p=`vec3 transformedNormal = objectNormal;
#ifdef USE_TANGENT
	vec3 transformedTangent = objectTangent;
#endif
#ifdef USE_BATCHING
	mat3 bm = mat3( batchingMatrix );
	transformedNormal /= vec3( dot( bm[ 0 ], bm[ 0 ] ), dot( bm[ 1 ], bm[ 1 ] ), dot( bm[ 2 ], bm[ 2 ] ) );
	transformedNormal = bm * transformedNormal;
	#ifdef USE_TANGENT
		transformedTangent = bm * transformedTangent;
	#endif
#endif
#ifdef USE_INSTANCING
	mat3 im = mat3( instanceMatrix );
	transformedNormal /= vec3( dot( im[ 0 ], im[ 0 ] ), dot( im[ 1 ], im[ 1 ] ), dot( im[ 2 ], im[ 2 ] ) );
	transformedNormal = im * transformedNormal;
	#ifdef USE_TANGENT
		transformedTangent = im * transformedTangent;
	#endif
#endif
transformedNormal = normalMatrix * transformedNormal;
#ifdef FLIP_SIDED
	transformedNormal = - transformedNormal;
#endif
#ifdef USE_TANGENT
	transformedTangent = ( modelViewMatrix * vec4( transformedTangent, 0.0 ) ).xyz;
#endif`,Zp=`#ifdef USE_DISPLACEMENTMAP
	uniform sampler2D displacementMap;
	uniform float displacementScale;
	uniform float displacementBias;
#endif`,Jp=`#ifdef USE_DISPLACEMENTMAP
	transformed += normalize( objectNormal ) * ( texture2D( displacementMap, vDisplacementMapUv ).x * displacementScale + displacementBias );
#endif`,Kp=`#ifdef USE_EMISSIVEMAP
	vec4 emissiveColor = texture2D( emissiveMap, vEmissiveMapUv );
	#ifdef DECODE_VIDEO_TEXTURE_EMISSIVE
		emissiveColor = sRGBTransferEOTF( emissiveColor );
	#endif
	totalEmissiveRadiance *= emissiveColor.rgb;
#endif`,jp=`#ifdef USE_EMISSIVEMAP
	uniform sampler2D emissiveMap;
#endif`,Qp="gl_FragColor = linearToOutputTexel( gl_FragColor );",t1=`vec4 LinearTransferOETF( in vec4 value ) {
	return value;
}
vec4 sRGBTransferEOTF( in vec4 value ) {
	return vec4( mix( pow( value.rgb * 0.9478672986 + vec3( 0.0521327014 ), vec3( 2.4 ) ), value.rgb * 0.0773993808, vec3( lessThanEqual( value.rgb, vec3( 0.04045 ) ) ) ), value.a );
}
vec4 sRGBTransferOETF( in vec4 value ) {
	return vec4( mix( pow( value.rgb, vec3( 0.41666 ) ) * 1.055 - vec3( 0.055 ), value.rgb * 12.92, vec3( lessThanEqual( value.rgb, vec3( 0.0031308 ) ) ) ), value.a );
}`,e1=`#ifdef USE_ENVMAP
	#ifdef ENV_WORLDPOS
		vec3 cameraToFrag;
		if ( isOrthographic ) {
			cameraToFrag = normalize( vec3( - viewMatrix[ 0 ][ 2 ], - viewMatrix[ 1 ][ 2 ], - viewMatrix[ 2 ][ 2 ] ) );
		} else {
			cameraToFrag = normalize( vWorldPosition - cameraPosition );
		}
		vec3 worldNormal = transformNormalByInverseViewMatrix( normal, viewMatrix );
		#ifdef ENVMAP_MODE_REFLECTION
			vec3 reflectVec = reflect( cameraToFrag, worldNormal );
		#else
			vec3 reflectVec = refract( cameraToFrag, worldNormal, refractionRatio );
		#endif
	#else
		vec3 reflectVec = vReflect;
	#endif
	#ifdef ENVMAP_TYPE_CUBE
		vec4 envColor = textureCube( envMap, envMapRotation * reflectVec );
		#ifdef ENVMAP_BLENDING_MULTIPLY
			outgoingLight = mix( outgoingLight, outgoingLight * envColor.xyz, specularStrength * reflectivity );
		#elif defined( ENVMAP_BLENDING_MIX )
			outgoingLight = mix( outgoingLight, envColor.xyz, specularStrength * reflectivity );
		#elif defined( ENVMAP_BLENDING_ADD )
			outgoingLight += envColor.xyz * specularStrength * reflectivity;
		#endif
	#endif
#endif`,n1=`#ifdef USE_ENVMAP
	uniform float envMapIntensity;
	uniform mat3 envMapRotation;
	#ifdef ENVMAP_TYPE_CUBE
		uniform samplerCube envMap;
	#else
		uniform sampler2D envMap;
	#endif
#endif`,i1=`#ifdef USE_ENVMAP
	uniform float reflectivity;
	#if defined( USE_BUMPMAP ) || defined( USE_NORMALMAP ) || defined( PHONG ) || defined( LAMBERT )
		#define ENV_WORLDPOS
	#endif
	#ifdef ENV_WORLDPOS
		varying vec3 vWorldPosition;
		uniform float refractionRatio;
	#else
		varying vec3 vReflect;
	#endif
#endif`,s1=`#ifdef USE_ENVMAP
	#if defined( USE_BUMPMAP ) || defined( USE_NORMALMAP ) || defined( PHONG ) || defined( LAMBERT )
		#define ENV_WORLDPOS
	#endif
	#ifdef ENV_WORLDPOS
		
		varying vec3 vWorldPosition;
	#else
		varying vec3 vReflect;
		uniform float refractionRatio;
	#endif
#endif`,r1=`#ifdef USE_ENVMAP
	#ifdef ENV_WORLDPOS
		vWorldPosition = worldPosition.xyz;
	#else
		vec3 cameraToVertex;
		if ( isOrthographic ) {
			cameraToVertex = normalize( vec3( - viewMatrix[ 0 ][ 2 ], - viewMatrix[ 1 ][ 2 ], - viewMatrix[ 2 ][ 2 ] ) );
		} else {
			cameraToVertex = normalize( worldPosition.xyz - cameraPosition );
		}
		vec3 worldNormal = transformNormalByInverseViewMatrix( transformedNormal, viewMatrix );
		#ifdef ENVMAP_MODE_REFLECTION
			vReflect = reflect( cameraToVertex, worldNormal );
		#else
			vReflect = refract( cameraToVertex, worldNormal, refractionRatio );
		#endif
	#endif
#endif`,o1=`#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
#endif`,a1=`#ifdef USE_FOG
	varying float vFogDepth;
#endif`,l1=`#ifdef USE_FOG
	#ifdef FOG_EXP2
		float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
	#else
		float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
	#endif
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
#endif`,c1=`#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif`,u1=`#ifdef USE_GRADIENTMAP
	uniform sampler2D gradientMap;
#endif
vec3 getGradientIrradiance( vec3 normal, vec3 lightDirection ) {
	float dotNL = dot( normal, lightDirection );
	vec2 coord = vec2( dotNL * 0.5 + 0.5, 0.0 );
	#ifdef USE_GRADIENTMAP
		return vec3( texture2D( gradientMap, coord ).r );
	#else
		vec2 fw = fwidth( coord ) * 0.5;
		return mix( vec3( 0.7 ), vec3( 1.0 ), smoothstep( 0.7 - fw.x, 0.7 + fw.x, coord.x ) );
	#endif
}`,h1=`#ifdef USE_LIGHTMAP
	uniform sampler2D lightMap;
	uniform float lightMapIntensity;
#endif`,d1=`LambertMaterial material;
material.diffuseColor = diffuseColor.rgb;
material.specularStrength = specularStrength;`,f1=`varying vec3 vViewPosition;
struct LambertMaterial {
	vec3 diffuseColor;
	float specularStrength;
};
void RE_Direct_Lambert( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
	float dotNL = saturate( dot( geometryNormal, directLight.direction ) );
	vec3 irradiance = dotNL * directLight.color;
	reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
}
void RE_IndirectDiffuse_Lambert( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
	reflectedLight.indirectDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
}
#define RE_Direct				RE_Direct_Lambert
#define RE_IndirectDiffuse		RE_IndirectDiffuse_Lambert`,p1=`uniform bool receiveShadow;
uniform vec3 ambientLightColor;
#if defined( USE_LIGHT_PROBES )
	uniform vec3 lightProbe[ 9 ];
#endif
vec3 shGetIrradianceAt( in vec3 normal, in vec3 shCoefficients[ 9 ] ) {
	float x = normal.x, y = normal.y, z = normal.z;
	vec3 result = shCoefficients[ 0 ] * 0.886227;
	result += shCoefficients[ 1 ] * 2.0 * 0.511664 * y;
	result += shCoefficients[ 2 ] * 2.0 * 0.511664 * z;
	result += shCoefficients[ 3 ] * 2.0 * 0.511664 * x;
	result += shCoefficients[ 4 ] * 2.0 * 0.429043 * x * y;
	result += shCoefficients[ 5 ] * 2.0 * 0.429043 * y * z;
	result += shCoefficients[ 6 ] * ( 0.743125 * z * z - 0.247708 );
	result += shCoefficients[ 7 ] * 2.0 * 0.429043 * x * z;
	result += shCoefficients[ 8 ] * 0.429043 * ( x * x - y * y );
	return result;
}
vec3 getLightProbeIrradiance( const in vec3 lightProbe[ 9 ], const in vec3 normal ) {
	vec3 worldNormal = transformNormalByInverseViewMatrix( normal, viewMatrix );
	vec3 irradiance = shGetIrradianceAt( worldNormal, lightProbe );
	return irradiance;
}
vec3 getAmbientLightIrradiance( const in vec3 ambientLightColor ) {
	vec3 irradiance = ambientLightColor;
	return irradiance;
}
float getDistanceAttenuation( const in float lightDistance, const in float cutoffDistance, const in float decayExponent ) {
	float distanceFalloff = 1.0 / max( pow( lightDistance, decayExponent ), 0.01 );
	if ( cutoffDistance > 0.0 ) {
		distanceFalloff *= pow2( saturate( 1.0 - pow4( lightDistance / cutoffDistance ) ) );
	}
	return distanceFalloff;
}
float getSpotAttenuation( const in float coneCosine, const in float penumbraCosine, const in float angleCosine ) {
	return smoothstep( coneCosine, penumbraCosine, angleCosine );
}
#if NUM_SUN_LIGHTS > 0
	struct SunLight {
		vec3 direction;
		vec3 color;
	};
	uniform SunLight sunLights[ NUM_SUN_LIGHTS ];
	void getSunLightInfo( const in SunLight sunLight, out IncidentLight light ) {
		light.color = sunLight.color;
		light.direction = sunLight.direction;
		light.visible = true;
	}
#endif
#if NUM_DIR_LIGHTS > 0
	struct DirectionalLight {
		vec3 direction;
		vec3 color;
	};
	uniform DirectionalLight directionalLights[ NUM_DIR_LIGHTS ];
	void getDirectionalLightInfo( const in DirectionalLight directionalLight, out IncidentLight light ) {
		light.color = directionalLight.color;
		light.direction = directionalLight.direction;
		light.visible = true;
	}
#endif
#if NUM_POINT_LIGHTS > 0
	struct PointLight {
		vec3 position;
		vec3 color;
		float distance;
		float decay;
	};
	uniform PointLight pointLights[ NUM_POINT_LIGHTS ];
	void getPointLightInfo( const in PointLight pointLight, const in vec3 geometryPosition, out IncidentLight light ) {
		vec3 lVector = pointLight.position - geometryPosition;
		light.direction = normalize( lVector );
		float lightDistance = length( lVector );
		light.color = pointLight.color;
		light.color *= getDistanceAttenuation( lightDistance, pointLight.distance, pointLight.decay );
		light.visible = ( light.color != vec3( 0.0 ) );
	}
#endif
#if NUM_SPOT_LIGHTS > 0
	struct SpotLight {
		vec3 position;
		vec3 direction;
		vec3 color;
		float distance;
		float decay;
		float coneCos;
		float penumbraCos;
	};
	uniform SpotLight spotLights[ NUM_SPOT_LIGHTS ];
	void getSpotLightInfo( const in SpotLight spotLight, const in vec3 geometryPosition, out IncidentLight light ) {
		vec3 lVector = spotLight.position - geometryPosition;
		light.direction = normalize( lVector );
		float angleCos = dot( light.direction, spotLight.direction );
		float spotAttenuation = getSpotAttenuation( spotLight.coneCos, spotLight.penumbraCos, angleCos );
		if ( spotAttenuation > 0.0 ) {
			float lightDistance = length( lVector );
			light.color = spotLight.color * spotAttenuation;
			light.color *= getDistanceAttenuation( lightDistance, spotLight.distance, spotLight.decay );
			light.visible = ( light.color != vec3( 0.0 ) );
		} else {
			light.color = vec3( 0.0 );
			light.visible = false;
		}
	}
#endif
#if NUM_RECT_AREA_LIGHTS > 0
	struct RectAreaLight {
		vec3 color;
		vec3 position;
		vec3 halfWidth;
		vec3 halfHeight;
	};
	uniform sampler2D ltc_1;	uniform sampler2D ltc_2;
	uniform RectAreaLight rectAreaLights[ NUM_RECT_AREA_LIGHTS ];
#endif
#if NUM_HEMI_LIGHTS > 0
	struct HemisphereLight {
		vec3 direction;
		vec3 skyColor;
		vec3 groundColor;
	};
	uniform HemisphereLight hemisphereLights[ NUM_HEMI_LIGHTS ];
	vec3 getHemisphereLightIrradiance( const in HemisphereLight hemiLight, const in vec3 normal ) {
		float dotNL = dot( normal, hemiLight.direction );
		float hemiDiffuseWeight = 0.5 * dotNL + 0.5;
		vec3 irradiance = mix( hemiLight.groundColor, hemiLight.skyColor, hemiDiffuseWeight );
		return irradiance;
	}
#endif
#include <lightprobes_pars_fragment>`,m1=`#ifdef USE_ENVMAP
	vec3 getIBLIrradiance( const in vec3 normal ) {
		#ifdef ENVMAP_TYPE_CUBE_UV
			vec3 worldNormal = transformNormalByInverseViewMatrix( normal, viewMatrix );
			vec4 envMapColor = textureCubeUV( envMap, envMapRotation * worldNormal, 1.0 );
			return PI * envMapColor.rgb * envMapIntensity;
		#else
			return vec3( 0.0 );
		#endif
	}
	vec3 getIBLRadiance( const in vec3 viewDir, const in vec3 normal, const in float roughness ) {
		#ifdef ENVMAP_TYPE_CUBE_UV
			vec3 reflectVec = reflect( - viewDir, normal );
			reflectVec = normalize( mix( reflectVec, normal, pow4( roughness ) ) );
			reflectVec = transformDirectionByInverseViewMatrix( reflectVec, viewMatrix );
			vec4 envMapColor = textureCubeUV( envMap, envMapRotation * reflectVec, roughness );
			return envMapColor.rgb * envMapIntensity;
		#else
			return vec3( 0.0 );
		#endif
	}
	#ifdef USE_RETROREFLECTION
		vec3 getIBLRetroRadiance( const in vec3 viewDir, const in vec3 normal, const in float roughness ) {
			#ifdef ENVMAP_TYPE_CUBE_UV
				vec3 retroVec = normalize( mix( viewDir, normal, pow4( roughness ) ) );
				retroVec = transformDirectionByInverseViewMatrix( retroVec, viewMatrix );
				vec4 envMapColor = textureCubeUV( envMap, envMapRotation * retroVec, roughness );
				return envMapColor.rgb * envMapIntensity;
			#else
				return vec3( 0.0 );
			#endif
		}
	#endif
	#ifdef USE_ANISOTROPY
		vec3 getIBLAnisotropyRadiance( const in vec3 viewDir, const in vec3 normal, const in float roughness, const in vec3 bitangent, const in float anisotropy ) {
			#ifdef ENVMAP_TYPE_CUBE_UV
				vec3 bentNormal = cross( bitangent, viewDir );
				bentNormal = normalize( cross( bentNormal, bitangent ) );
				bentNormal = normalize( mix( bentNormal, normal, pow2( pow2( 1.0 - anisotropy * ( 1.0 - roughness ) ) ) ) );
				return getIBLRadiance( viewDir, bentNormal, roughness );
			#else
				return vec3( 0.0 );
			#endif
		}
		#ifdef USE_RETROREFLECTION
			vec3 getIBLAnisotropyRetroRadiance( const in vec3 viewDir, const in vec3 normal, const in float roughness, const in vec3 bitangent, const in float anisotropy ) {
				#ifdef ENVMAP_TYPE_CUBE_UV
					vec3 bentNormal = cross( bitangent, viewDir );
					bentNormal = normalize( cross( bentNormal, bitangent ) );
					bentNormal = normalize( mix( bentNormal, normal, pow2( pow2( 1.0 - anisotropy * ( 1.0 - roughness ) ) ) ) );
					return getIBLRetroRadiance( viewDir, bentNormal, roughness );
				#else
					return vec3( 0.0 );
				#endif
			}
		#endif
	#endif
#endif`,g1=`ToonMaterial material;
material.diffuseColor = diffuseColor.rgb;`,x1=`varying vec3 vViewPosition;
struct ToonMaterial {
	vec3 diffuseColor;
};
void RE_Direct_Toon( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in ToonMaterial material, inout ReflectedLight reflectedLight ) {
	vec3 irradiance = getGradientIrradiance( geometryNormal, directLight.direction ) * directLight.color;
	reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
}
void RE_IndirectDiffuse_Toon( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in ToonMaterial material, inout ReflectedLight reflectedLight ) {
	reflectedLight.indirectDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
}
#define RE_Direct				RE_Direct_Toon
#define RE_IndirectDiffuse		RE_IndirectDiffuse_Toon`,y1=`BlinnPhongMaterial material;
material.diffuseColor = diffuseColor.rgb;
material.specularColor = specular;
material.specularShininess = shininess;
material.specularStrength = specularStrength;`,_1=`varying vec3 vViewPosition;
struct BlinnPhongMaterial {
	vec3 diffuseColor;
	vec3 specularColor;
	float specularShininess;
	float specularStrength;
};
void RE_Direct_BlinnPhong( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in BlinnPhongMaterial material, inout ReflectedLight reflectedLight ) {
	float dotNL = saturate( dot( geometryNormal, directLight.direction ) );
	vec3 irradiance = dotNL * directLight.color;
	reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
	reflectedLight.directSpecular += irradiance * BRDF_BlinnPhong( directLight.direction, geometryViewDir, geometryNormal, material.specularColor, material.specularShininess ) * material.specularStrength;
}
void RE_IndirectDiffuse_BlinnPhong( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in BlinnPhongMaterial material, inout ReflectedLight reflectedLight ) {
	reflectedLight.indirectDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
}
#define RE_Direct				RE_Direct_BlinnPhong
#define RE_IndirectDiffuse		RE_IndirectDiffuse_BlinnPhong`,v1=`PhysicalMaterial material;
material.diffuseColor = diffuseColor.rgb;
material.diffuseContribution = diffuseColor.rgb * ( 1.0 - metalnessFactor );
material.metalness = metalnessFactor;
vec3 dxy = max( abs( dFdx( nonPerturbedNormal ) ), abs( dFdy( nonPerturbedNormal ) ) );
float geometryRoughness = max( max( dxy.x, dxy.y ), dxy.z );
material.roughness = max( roughnessFactor, 0.0525 );material.roughness += geometryRoughness;
material.roughness = min( material.roughness, 1.0 );
#ifdef IOR
	material.ior = ior;
	#ifdef USE_SPECULAR
		float specularIntensityFactor = specularIntensity;
		vec3 specularColorFactor = specularColor;
		#ifdef USE_SPECULAR_COLORMAP
			specularColorFactor *= texture2D( specularColorMap, vSpecularColorMapUv ).rgb;
		#endif
		#ifdef USE_SPECULAR_INTENSITYMAP
			specularIntensityFactor *= texture2D( specularIntensityMap, vSpecularIntensityMapUv ).a;
		#endif
		material.specularF90 = mix( specularIntensityFactor, 1.0, metalnessFactor );
	#else
		float specularIntensityFactor = 1.0;
		vec3 specularColorFactor = vec3( 1.0 );
		material.specularF90 = 1.0;
	#endif
	material.specularColor = min( pow2( ( material.ior - 1.0 ) / ( material.ior + 1.0 ) ) * specularColorFactor, vec3( 1.0 ) ) * specularIntensityFactor;
	material.specularColorBlended = mix( material.specularColor, diffuseColor.rgb, metalnessFactor );
#else
	material.specularColor = vec3( 0.04 );
	material.specularColorBlended = mix( material.specularColor, diffuseColor.rgb, metalnessFactor );
	material.specularF90 = 1.0;
#endif
#ifdef USE_CLEARCOAT
	material.clearcoat = clearcoat;
	material.clearcoatRoughness = clearcoatRoughness;
	material.clearcoatF0 = vec3( 0.04 );
	material.clearcoatF90 = 1.0;
	#ifdef USE_CLEARCOATMAP
		material.clearcoat *= texture2D( clearcoatMap, vClearcoatMapUv ).x;
	#endif
	#ifdef USE_CLEARCOAT_ROUGHNESSMAP
		material.clearcoatRoughness *= texture2D( clearcoatRoughnessMap, vClearcoatRoughnessMapUv ).y;
	#endif
	material.clearcoat = saturate( material.clearcoat );	material.clearcoatRoughness = max( material.clearcoatRoughness, 0.0525 );
	material.clearcoatRoughness += geometryRoughness;
	material.clearcoatRoughness = min( material.clearcoatRoughness, 1.0 );
#endif
#ifdef USE_DISPERSION
	material.dispersion = dispersion;
#endif
#ifdef USE_RETROREFLECTION
	material.retroreflectivity = retroreflectivity;
#endif
#ifdef USE_IRIDESCENCE
	material.iridescence = iridescence;
	material.iridescenceIOR = iridescenceIOR;
	#ifdef USE_IRIDESCENCEMAP
		material.iridescence *= texture2D( iridescenceMap, vIridescenceMapUv ).r;
	#endif
	#ifdef USE_IRIDESCENCE_THICKNESSMAP
		material.iridescenceThickness = (iridescenceThicknessMaximum - iridescenceThicknessMinimum) * texture2D( iridescenceThicknessMap, vIridescenceThicknessMapUv ).g + iridescenceThicknessMinimum;
	#else
		material.iridescenceThickness = iridescenceThicknessMaximum;
	#endif
#endif
#ifdef USE_SHEEN
	material.sheenColor = sheenColor;
	#ifdef USE_SHEEN_COLORMAP
		material.sheenColor *= texture2D( sheenColorMap, vSheenColorMapUv ).rgb;
	#endif
	material.sheenRoughness = clamp( sheenRoughness, 0.0001, 1.0 );
	#ifdef USE_SHEEN_ROUGHNESSMAP
		material.sheenRoughness *= texture2D( sheenRoughnessMap, vSheenRoughnessMapUv ).a;
	#endif
#endif
#ifdef USE_ANISOTROPY
	#ifdef USE_ANISOTROPYMAP
		mat2 anisotropyMat = mat2( anisotropyVector.x, anisotropyVector.y, - anisotropyVector.y, anisotropyVector.x );
		vec3 anisotropyPolar = texture2D( anisotropyMap, vAnisotropyMapUv ).rgb;
		vec2 anisotropyV = anisotropyMat * normalize( 2.0 * anisotropyPolar.rg - vec2( 1.0 ) ) * anisotropyPolar.b;
	#else
		vec2 anisotropyV = anisotropyVector;
	#endif
	material.anisotropy = length( anisotropyV );
	if( material.anisotropy == 0.0 ) {
		anisotropyV = vec2( 1.0, 0.0 );
	} else {
		anisotropyV /= material.anisotropy;
		material.anisotropy = saturate( material.anisotropy );
	}
	material.alphaT = mix( pow2( material.roughness ), 1.0, pow2( material.anisotropy ) );
	material.anisotropyT = tbn[ 0 ] * anisotropyV.x + tbn[ 1 ] * anisotropyV.y;
	material.anisotropyB = tbn[ 1 ] * anisotropyV.x - tbn[ 0 ] * anisotropyV.y;
#endif`,b1=`uniform sampler2D dfgLUT;
struct PhysicalMaterial {
	vec3 diffuseColor;
	vec3 diffuseContribution;
	vec3 specularColor;
	vec3 specularColorBlended;
	float roughness;
	float metalness;
	float specularF90;
	float dispersion;
	vec2 dfg;
	vec3 multiScatteringCompensation;
	#ifdef USE_RETROREFLECTION
		float retroreflectivity;
	#endif
	#ifdef USE_CLEARCOAT
		float clearcoat;
		float clearcoatRoughness;
		vec3 clearcoatF0;
		float clearcoatF90;
	#endif
	#ifdef USE_IRIDESCENCE
		float iridescence;
		float iridescenceIOR;
		float iridescenceThickness;
		vec3 iridescenceFresnel;
		vec3 iridescenceF0Dielectric;
		vec3 iridescenceF0Metallic;
	#endif
	#ifdef USE_SHEEN
		vec3 sheenColor;
		float sheenRoughness;
	#endif
	#ifdef IOR
		float ior;
	#endif
	#ifdef USE_TRANSMISSION
		float transmission;
		float transmissionAlpha;
		float thickness;
		float attenuationDistance;
		vec3 attenuationColor;
	#endif
	#ifdef USE_ANISOTROPY
		float anisotropy;
		float alphaT;
		vec3 anisotropyT;
		vec3 anisotropyB;
	#endif
};
vec3 clearcoatSpecularDirect = vec3( 0.0 );
vec3 clearcoatSpecularIndirect = vec3( 0.0 );
vec3 sheenSpecularDirect = vec3( 0.0 );
vec3 sheenSpecularIndirect = vec3(0.0 );
vec3 Schlick_to_F0( const in vec3 f, const in float f90, const in float dotVH ) {
    float x = clamp( 1.0 - dotVH, 0.0, 1.0 );
    float x2 = x * x;
    float x5 = clamp( x * x2 * x2, 0.0, 0.9999 );
    return ( f - vec3( f90 ) * x5 ) / ( 1.0 - x5 );
}
float V_GGX_SmithCorrelated( const in float alpha, const in float dotNL, const in float dotNV ) {
	float a2 = pow2( alpha );
	float gv = dotNL * sqrt( a2 + ( 1.0 - a2 ) * pow2( dotNV ) );
	float gl = dotNV * sqrt( a2 + ( 1.0 - a2 ) * pow2( dotNL ) );
	return 0.5 / max( gv + gl, EPSILON );
}
float D_GGX( const in float alpha, const in float dotNH ) {
	float a2 = pow2( alpha );
	float denom = pow2( dotNH ) * ( a2 - 1.0 ) + 1.0;
	return RECIPROCAL_PI * a2 / pow2( denom );
}
#ifdef USE_ANISOTROPY
	float V_GGX_SmithCorrelated_Anisotropic( const in float alphaT, const in float alphaB, const in float dotTV, const in float dotBV, const in float dotTL, const in float dotBL, const in float dotNV, const in float dotNL ) {
		float gv = dotNL * length( vec3( alphaT * dotTV, alphaB * dotBV, dotNV ) );
		float gl = dotNV * length( vec3( alphaT * dotTL, alphaB * dotBL, dotNL ) );
		return 0.5 / max( gv + gl, EPSILON );
	}
	float D_GGX_Anisotropic( const in float alphaT, const in float alphaB, const in float dotNH, const in float dotTH, const in float dotBH ) {
		float a2 = alphaT * alphaB;
		highp vec3 v = vec3( alphaB * dotTH, alphaT * dotBH, a2 * dotNH );
		highp float v2 = dot( v, v );
		float w2 = a2 / v2;
		return RECIPROCAL_PI * a2 * pow2 ( w2 );
	}
#endif
#ifdef USE_CLEARCOAT
	vec3 BRDF_GGX_Clearcoat( const in vec3 lightDir, const in vec3 viewDir, const in vec3 normal, const in PhysicalMaterial material) {
		vec3 f0 = material.clearcoatF0;
		float f90 = material.clearcoatF90;
		float roughness = material.clearcoatRoughness;
		float alpha = pow2( roughness );
		vec3 halfDir = normalize( lightDir + viewDir );
		float dotNL = saturate( dot( normal, lightDir ) );
		float dotNV = saturate( dot( normal, viewDir ) );
		float dotNH = saturate( dot( normal, halfDir ) );
		float dotVH = saturate( dot( viewDir, halfDir ) );
		vec3 F = F_Schlick( f0, f90, dotVH );
		float V = V_GGX_SmithCorrelated( alpha, dotNL, dotNV );
		float D = D_GGX( alpha, dotNH );
		return F * ( V * D );
	}
#endif
vec3 BRDF_GGX( const in vec3 lightDir, const in vec3 viewDir, const in vec3 normal, const in PhysicalMaterial material ) {
	vec3 f0 = material.specularColorBlended;
	float f90 = material.specularF90;
	float roughness = material.roughness;
	float alpha = pow2( roughness );
	vec3 halfDir = normalize( lightDir + viewDir );
	float dotNL = saturate( dot( normal, lightDir ) );
	float dotNV = saturate( dot( normal, viewDir ) );
	float dotNH = saturate( dot( normal, halfDir ) );
	float dotVH = saturate( dot( viewDir, halfDir ) );
	vec3 F = F_Schlick( f0, f90, dotVH );
	#ifdef USE_IRIDESCENCE
		F = mix( F, material.iridescenceFresnel, material.iridescence );
	#endif
	#ifdef USE_ANISOTROPY
		float dotTL = dot( material.anisotropyT, lightDir );
		float dotTV = dot( material.anisotropyT, viewDir );
		float dotTH = dot( material.anisotropyT, halfDir );
		float dotBL = dot( material.anisotropyB, lightDir );
		float dotBV = dot( material.anisotropyB, viewDir );
		float dotBH = dot( material.anisotropyB, halfDir );
		float V = V_GGX_SmithCorrelated_Anisotropic( material.alphaT, alpha, dotTV, dotBV, dotTL, dotBL, dotNV, dotNL );
		float D = D_GGX_Anisotropic( material.alphaT, alpha, dotNH, dotTH, dotBH );
	#else
		float V = V_GGX_SmithCorrelated( alpha, dotNL, dotNV );
		float D = D_GGX( alpha, dotNH );
	#endif
	return F * ( V * D );
}
vec2 LTC_Uv( const in vec3 N, const in vec3 V, const in float roughness ) {
	const float LUT_SIZE = 64.0;
	const float LUT_SCALE = ( LUT_SIZE - 1.0 ) / LUT_SIZE;
	const float LUT_BIAS = 0.5 / LUT_SIZE;
	float dotNV = saturate( dot( N, V ) );
	vec2 uv = vec2( roughness, sqrt( 1.0 - dotNV ) );
	uv = uv * LUT_SCALE + LUT_BIAS;
	return uv;
}
float LTC_ClippedSphereFormFactor( const in vec3 f ) {
	float l = length( f );
	return max( ( l * l + f.z ) / ( l + 1.0 ), 0.0 );
}
vec3 LTC_EdgeVectorFormFactor( const in vec3 v1, const in vec3 v2 ) {
	float x = dot( v1, v2 );
	float y = abs( x );
	float a = 0.8543985 + ( 0.4965155 + 0.0145206 * y ) * y;
	float b = 3.4175940 + ( 4.1616724 + y ) * y;
	float v = a / b;
	float theta_sintheta = ( x > 0.0 ) ? v : 0.5 * inversesqrt( max( 1.0 - x * x, 1e-7 ) ) - v;
	return cross( v1, v2 ) * theta_sintheta;
}
vec3 LTC_Evaluate( const in vec3 N, const in vec3 V, const in vec3 P, const in mat3 mInv, const in vec3 rectCoords[ 4 ] ) {
	vec3 v1 = rectCoords[ 1 ] - rectCoords[ 0 ];
	vec3 v2 = rectCoords[ 3 ] - rectCoords[ 0 ];
	vec3 lightNormal = cross( v1, v2 );
	if( dot( lightNormal, P - rectCoords[ 0 ] ) < 0.0 ) return vec3( 0.0 );
	vec3 T1, T2;
	T1 = normalize( V - N * dot( V, N ) );
	T2 = - cross( N, T1 );
	mat3 mat = mInv * transpose( mat3( T1, T2, N ) );
	vec3 coords[ 4 ];
	coords[ 0 ] = mat * ( rectCoords[ 0 ] - P );
	coords[ 1 ] = mat * ( rectCoords[ 1 ] - P );
	coords[ 2 ] = mat * ( rectCoords[ 2 ] - P );
	coords[ 3 ] = mat * ( rectCoords[ 3 ] - P );
	coords[ 0 ] = normalize( coords[ 0 ] );
	coords[ 1 ] = normalize( coords[ 1 ] );
	coords[ 2 ] = normalize( coords[ 2 ] );
	coords[ 3 ] = normalize( coords[ 3 ] );
	vec3 vectorFormFactor = vec3( 0.0 );
	vectorFormFactor += LTC_EdgeVectorFormFactor( coords[ 0 ], coords[ 1 ] );
	vectorFormFactor += LTC_EdgeVectorFormFactor( coords[ 1 ], coords[ 2 ] );
	vectorFormFactor += LTC_EdgeVectorFormFactor( coords[ 2 ], coords[ 3 ] );
	vectorFormFactor += LTC_EdgeVectorFormFactor( coords[ 3 ], coords[ 0 ] );
	float result = LTC_ClippedSphereFormFactor( vectorFormFactor );
	return vec3( result );
}
#if defined( USE_SHEEN )
float D_Charlie( float roughness, float dotNH ) {
	float alpha = pow2( roughness );
	float invAlpha = 1.0 / alpha;
	float cos2h = dotNH * dotNH;
	float sin2h = max( 1.0 - cos2h, 0.0078125 );
	return ( 2.0 + invAlpha ) * pow( sin2h, invAlpha * 0.5 ) / ( 2.0 * PI );
}
float V_Neubelt( float dotNV, float dotNL ) {
	return saturate( 1.0 / ( 4.0 * ( dotNL + dotNV - dotNL * dotNV ) ) );
}
vec3 BRDF_Sheen( const in vec3 lightDir, const in vec3 viewDir, const in vec3 normal, vec3 sheenColor, const in float sheenRoughness ) {
	vec3 halfDir = normalize( lightDir + viewDir );
	float dotNL = saturate( dot( normal, lightDir ) );
	float dotNV = saturate( dot( normal, viewDir ) );
	float dotNH = saturate( dot( normal, halfDir ) );
	float D = D_Charlie( sheenRoughness, dotNH );
	float V = V_Neubelt( dotNV, dotNL );
	return sheenColor * ( D * V );
}
#endif
float IBLSheenBRDF( const in vec3 normal, const in vec3 viewDir, const in float roughness ) {
	float dotNV = saturate( dot( normal, viewDir ) );
	float r2 = roughness * roughness;
	float rInv = 1.0 / ( roughness + 0.1 );
	float a = -1.9362 + 1.0678 * roughness + 0.4573 * r2 - 0.8469 * rInv;
	float b = -0.6014 + 0.5538 * roughness - 0.4670 * r2 - 0.1255 * rInv;
	float DG = exp( a * dotNV + b );
	return saturate( DG );
}
vec3 EnvironmentBRDF( const in vec3 normal, const in vec3 viewDir, const in vec3 specularColor, const in float specularF90, const in float roughness ) {
	float dotNV = saturate( dot( normal, viewDir ) );
	vec2 fab = texture2D( dfgLUT, vec2( roughness, dotNV ) ).rg;
	return specularColor * fab.x + specularF90 * fab.y;
}
#ifdef USE_IRIDESCENCE
void computeMultiscatteringIridescence( const in vec2 fab, const in vec3 specularColor, const in float specularF90, const in float iridescence, const in vec3 iridescenceF0, inout vec3 singleScatter, inout vec3 multiScatter ) {
#else
void computeMultiscattering( const in vec2 fab, const in vec3 specularColor, const in float specularF90, inout vec3 singleScatter, inout vec3 multiScatter ) {
#endif
	#ifdef USE_IRIDESCENCE
		vec3 Fr = mix( specularColor, iridescenceF0, iridescence );
	#else
		vec3 Fr = specularColor;
	#endif
	vec3 FssEss = Fr * fab.x + specularF90 * fab.y;
	float Ess = fab.x + fab.y;
	float Ems = 1.0 - Ess;
	vec3 Favg = Fr + ( 1.0 - Fr ) * 0.047619;	vec3 Fms = FssEss * Favg / ( 1.0 - Ems * Favg );
	singleScatter += FssEss;
	multiScatter += Fms * Ems;
}
#if NUM_RECT_AREA_LIGHTS > 0
	void RE_Direct_RectArea_Physical( const in RectAreaLight rectAreaLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
		vec3 normal = geometryNormal;
		vec3 viewDir = geometryViewDir;
		vec3 position = geometryPosition;
		vec3 lightPos = rectAreaLight.position;
		vec3 halfWidth = rectAreaLight.halfWidth;
		vec3 halfHeight = rectAreaLight.halfHeight;
		vec3 lightColor = rectAreaLight.color;
		float roughness = material.roughness;
		vec3 rectCoords[ 4 ];
		rectCoords[ 0 ] = lightPos + halfWidth - halfHeight;		rectCoords[ 1 ] = lightPos - halfWidth - halfHeight;
		rectCoords[ 2 ] = lightPos - halfWidth + halfHeight;
		rectCoords[ 3 ] = lightPos + halfWidth + halfHeight;
		vec2 uv = LTC_Uv( normal, viewDir, roughness );
		vec4 t1 = texture2D( ltc_1, uv );
		vec4 t2 = texture2D( ltc_2, uv );
		mat3 mInv = mat3(
			vec3( t1.x, 0, t1.y ),
			vec3(    0, 1,    0 ),
			vec3( t1.z, 0, t1.w )
		);
		vec3 fresnel = ( material.specularColorBlended * t2.x + ( material.specularF90 - material.specularColorBlended ) * t2.y );
		reflectedLight.directSpecular += lightColor * fresnel * LTC_Evaluate( normal, viewDir, position, mInv, rectCoords );
		reflectedLight.directDiffuse += lightColor * material.diffuseContribution * LTC_Evaluate( normal, viewDir, position, mat3( 1.0 ), rectCoords );
		#ifdef USE_CLEARCOAT
			vec3 Ncc = geometryClearcoatNormal;
			vec2 uvClearcoat = LTC_Uv( Ncc, viewDir, material.clearcoatRoughness );
			vec4 t1Clearcoat = texture2D( ltc_1, uvClearcoat );
			vec4 t2Clearcoat = texture2D( ltc_2, uvClearcoat );
			mat3 mInvClearcoat = mat3(
				vec3( t1Clearcoat.x, 0, t1Clearcoat.y ),
				vec3(             0, 1,             0 ),
				vec3( t1Clearcoat.z, 0, t1Clearcoat.w )
			);
			vec3 fresnelClearcoat = material.clearcoatF0 * t2Clearcoat.x + ( material.clearcoatF90 - material.clearcoatF0 ) * t2Clearcoat.y;
			clearcoatSpecularDirect += lightColor * fresnelClearcoat * LTC_Evaluate( Ncc, viewDir, position, mInvClearcoat, rectCoords );
		#endif
	}
#endif
void RE_Direct_Physical( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	float dotNL = saturate( dot( geometryNormal, directLight.direction ) );
	vec3 irradiance = dotNL * directLight.color;
	#ifdef USE_CLEARCOAT
		float dotNLcc = saturate( dot( geometryClearcoatNormal, directLight.direction ) );
		vec3 ccIrradiance = dotNLcc * directLight.color;
		clearcoatSpecularDirect += ccIrradiance * BRDF_GGX_Clearcoat( directLight.direction, geometryViewDir, geometryClearcoatNormal, material );
	#endif
	#ifdef USE_SHEEN
 
 		sheenSpecularDirect += irradiance * BRDF_Sheen( directLight.direction, geometryViewDir, geometryNormal, material.sheenColor, material.sheenRoughness );
 
 		float sheenAlbedoV = IBLSheenBRDF( geometryNormal, geometryViewDir, material.sheenRoughness );
 		float sheenAlbedoL = IBLSheenBRDF( geometryNormal, directLight.direction, material.sheenRoughness );
 
 		float sheenEnergyComp = 1.0 - max3( material.sheenColor ) * max( sheenAlbedoV, sheenAlbedoL );
 
 		irradiance *= sheenEnergyComp;
 
 	#endif
	vec3 specularBRDF = BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );
	#ifdef USE_RETROREFLECTION
		vec3 retroViewDir = reflect( - geometryViewDir, geometryNormal );
		vec3 retroSpecularBRDF = BRDF_GGX( directLight.direction, retroViewDir, geometryNormal, material );
		specularBRDF = mix( specularBRDF, retroSpecularBRDF, saturate( material.retroreflectivity ) );
	#endif
	reflectedLight.directSpecular += irradiance * specularBRDF * material.multiScatteringCompensation;
	vec3 halfDir = normalize( directLight.direction + geometryViewDir );
	float dotVH = saturate( dot( geometryViewDir, halfDir ) );
	vec3 F = F_Schlick( material.specularColor, material.specularF90, dotVH );
	#ifdef USE_RETROREFLECTION
		vec3 retroHalfDir = normalize( directLight.direction + retroViewDir );
		float dotRetroVH = saturate( dot( retroViewDir, retroHalfDir ) );
		vec3 retroF = F_Schlick( material.specularColor, material.specularF90, dotRetroVH );
		F = mix( F, retroF, saturate( material.retroreflectivity ) );
	#endif
	reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );
}
void RE_IndirectDiffuse_Physical( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	vec3 singleScattering = vec3( 0.0 );
	vec3 multiScattering = vec3( 0.0 );
	#ifdef USE_IRIDESCENCE
		computeMultiscatteringIridescence( material.dfg, material.specularColor, material.specularF90, material.iridescence, material.iridescenceF0Dielectric, singleScattering, multiScattering );
	#else
		computeMultiscattering( material.dfg, material.specularColor, material.specularF90, singleScattering, multiScattering );
	#endif
	vec3 diffuse = irradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - singleScattering - multiScattering );
	#ifdef USE_SHEEN
		float sheenAlbedo = IBLSheenBRDF( geometryNormal, geometryViewDir, material.sheenRoughness );
		sheenSpecularIndirect += irradiance * material.sheenColor * sheenAlbedo * RECIPROCAL_PI;
		float sheenEnergyComp = 1.0 - max3( material.sheenColor ) * sheenAlbedo;
		diffuse *= sheenEnergyComp;
	#endif
	reflectedLight.indirectDiffuse += diffuse;
}
void RE_IndirectSpecular_Physical( const in vec3 radiance, const in vec3 irradiance, const in vec3 clearcoatRadiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight) {
	#ifdef USE_CLEARCOAT
		clearcoatSpecularIndirect += clearcoatRadiance * EnvironmentBRDF( geometryClearcoatNormal, geometryViewDir, material.clearcoatF0, material.clearcoatF90, material.clearcoatRoughness );
	#endif
	#ifdef USE_SHEEN
		sheenSpecularIndirect += irradiance * material.sheenColor * IBLSheenBRDF( geometryNormal, geometryViewDir, material.sheenRoughness ) * RECIPROCAL_PI;
 	#endif
	vec3 singleScatteringDielectric = vec3( 0.0 );
	vec3 multiScatteringDielectric = vec3( 0.0 );
	vec3 singleScatteringMetallic = vec3( 0.0 );
	vec3 multiScatteringMetallic = vec3( 0.0 );
	#ifdef USE_IRIDESCENCE
		computeMultiscatteringIridescence( material.dfg, material.specularColor, material.specularF90, material.iridescence, material.iridescenceF0Dielectric, singleScatteringDielectric, multiScatteringDielectric );
		computeMultiscatteringIridescence( material.dfg, material.diffuseColor, material.specularF90, material.iridescence, material.iridescenceF0Metallic, singleScatteringMetallic, multiScatteringMetallic );
	#else
		computeMultiscattering( material.dfg, material.specularColor, material.specularF90, singleScatteringDielectric, multiScatteringDielectric );
		computeMultiscattering( material.dfg, material.diffuseColor, material.specularF90, singleScatteringMetallic, multiScatteringMetallic );
	#endif
	vec3 singleScattering = mix( singleScatteringDielectric, singleScatteringMetallic, material.metalness );
	vec3 multiScattering = mix( multiScatteringDielectric, multiScatteringMetallic, material.metalness );
	vec3 totalScatteringDielectric = singleScatteringDielectric + multiScatteringDielectric;
	vec3 diffuse = material.diffuseContribution * ( 1.0 - totalScatteringDielectric );
	vec3 cosineWeightedIrradiance = irradiance * RECIPROCAL_PI;
	vec3 indirectSpecular = radiance * singleScattering;
	indirectSpecular += multiScattering * cosineWeightedIrradiance;
	vec3 indirectDiffuse = diffuse * cosineWeightedIrradiance;
	#ifdef USE_SHEEN
		float sheenAlbedo = IBLSheenBRDF( geometryNormal, geometryViewDir, material.sheenRoughness );
		float sheenEnergyComp = 1.0 - max3( material.sheenColor ) * sheenAlbedo;
		indirectSpecular *= sheenEnergyComp;
		indirectDiffuse *= sheenEnergyComp;
	#endif
	reflectedLight.indirectSpecular += indirectSpecular;
	reflectedLight.indirectDiffuse += indirectDiffuse;
}
#define RE_Direct				RE_Direct_Physical
#define RE_Direct_RectArea		RE_Direct_RectArea_Physical
#define RE_IndirectDiffuse		RE_IndirectDiffuse_Physical
#define RE_IndirectSpecular		RE_IndirectSpecular_Physical
float computeSpecularOcclusion( const in float dotNV, const in float ambientOcclusion, const in float roughness ) {
	return saturate( pow( dotNV + ambientOcclusion, exp2( - 16.0 * roughness - 1.0 ) ) - 1.0 + ambientOcclusion );
}`,M1=`
vec3 geometryPosition = - vViewPosition;
vec3 geometryNormal = normal;
vec3 geometryViewDir = ( isOrthographic ) ? vec3( 0, 0, 1 ) : normalize( vViewPosition );
vec3 geometryClearcoatNormal = vec3( 0.0 );
#ifdef USE_CLEARCOAT
	geometryClearcoatNormal = clearcoatNormal;
#endif
#ifdef USE_IRIDESCENCE
	float dotNVi = saturate( dot( normal, geometryViewDir ) );
	if ( material.iridescenceThickness == 0.0 ) {
		material.iridescence = 0.0;
	} else {
		material.iridescence = saturate( material.iridescence );
	}
	if ( material.iridescence > 0.0 ) {
		vec3 iridescenceFresnelDielectric = evalIridescence( 1.0, material.iridescenceIOR, dotNVi, material.iridescenceThickness, material.specularColor );
		vec3 iridescenceFresnelMetallic = evalIridescence( 1.0, material.iridescenceIOR, dotNVi, material.iridescenceThickness, material.diffuseColor );
		material.iridescenceFresnel = mix( iridescenceFresnelDielectric, iridescenceFresnelMetallic, material.metalness );
		material.iridescenceF0Dielectric = Schlick_to_F0( iridescenceFresnelDielectric, 1.0, dotNVi );
		material.iridescenceF0Metallic = Schlick_to_F0( iridescenceFresnelMetallic, 1.0, dotNVi );
	}
#endif
#ifdef STANDARD
	float dotNVms = saturate( dot( geometryNormal, geometryViewDir ) );
	material.dfg = texture2D( dfgLUT, vec2( material.roughness, dotNVms ) ).rg;
	#if ( NUM_SUN_LIGHTS > 0 || NUM_DIR_LIGHTS > 0 || NUM_POINT_LIGHTS > 0 || NUM_SPOT_LIGHTS > 0 )
		float EssMs = material.dfg.x + material.dfg.y;
		material.multiScatteringCompensation = 1.0 + material.specularColorBlended * ( 1.0 / EssMs - 1.0 );
	#endif
#endif
IncidentLight directLight;
#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )
	PointLight pointLight;
	#if defined( USE_SHADOWMAP ) && NUM_POINT_LIGHT_SHADOWS > 0
	PointLightShadow pointLightShadow;
	#endif
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {
		pointLight = pointLights[ i ];
		getPointLightInfo( pointLight, geometryPosition, directLight );
		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_POINT_LIGHT_SHADOWS ) && ( defined( SHADOWMAP_TYPE_PCF ) || defined( SHADOWMAP_TYPE_BASIC ) )
		pointLightShadow = pointLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getPointShadow( pointShadowMap[ i ], pointLightShadow.shadowMapSize, pointLightShadow.shadowIntensity, pointLightShadow.shadowBias, pointLightShadow.shadowRadius, vPointShadowCoord[ i ], pointLightShadow.shadowCameraNear, pointLightShadow.shadowCameraFar ) : 1.0;
		#endif
		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}
	#pragma unroll_loop_end
#endif
#if ( NUM_SPOT_LIGHTS > 0 ) && defined( RE_Direct )
	SpotLight spotLight;
	vec4 spotColor;
	vec3 spotLightCoord;
	bool inSpotLightMap;
	#if defined( USE_SHADOWMAP ) && NUM_SPOT_LIGHT_SHADOWS > 0
	SpotLightShadow spotLightShadow;
	#endif
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_SPOT_LIGHTS; i ++ ) {
		spotLight = spotLights[ i ];
		getSpotLightInfo( spotLight, geometryPosition, directLight );
		#if ( UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS_WITH_MAPS )
		#define SPOT_LIGHT_MAP_INDEX UNROLLED_LOOP_INDEX
		#elif ( UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS )
		#define SPOT_LIGHT_MAP_INDEX NUM_SPOT_LIGHT_MAPS
		#else
		#define SPOT_LIGHT_MAP_INDEX ( UNROLLED_LOOP_INDEX - NUM_SPOT_LIGHT_SHADOWS + NUM_SPOT_LIGHT_SHADOWS_WITH_MAPS )
		#endif
		#if ( SPOT_LIGHT_MAP_INDEX < NUM_SPOT_LIGHT_MAPS )
			spotLightCoord = vSpotLightCoord[ i ].xyz / vSpotLightCoord[ i ].w;
			inSpotLightMap = all( lessThan( abs( spotLightCoord * 2. - 1. ), vec3( 1.0 ) ) );
			spotColor = texture2D( spotLightMap[ SPOT_LIGHT_MAP_INDEX ], spotLightCoord.xy );
			directLight.color = inSpotLightMap ? directLight.color * spotColor.rgb : directLight.color;
		#endif
		#undef SPOT_LIGHT_MAP_INDEX
		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS )
		spotLightShadow = spotLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( spotShadowMap[ i ], spotLightShadow.shadowMapSize, spotLightShadow.shadowIntensity, spotLightShadow.shadowBias, spotLightShadow.shadowRadius, vSpotLightCoord[ i ] ) : 1.0;
		#endif
		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}
	#pragma unroll_loop_end
#endif
#if ( NUM_SUN_LIGHTS > 0 ) && defined( RE_Direct )
	SunLight sunLight;
	#if defined( USE_SHADOWMAP ) && NUM_SUN_LIGHT_SHADOWS > 0
	SunLightShadow sunLightShadow;
	#endif
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_SUN_LIGHTS; i ++ ) {
		sunLight = sunLights[ i ];
		getSunLightInfo( sunLight, directLight );
		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_SUN_LIGHT_SHADOWS )
		sunLightShadow = sunLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getSunShadow( sunShadowMap[ i ], sunLightShadow, UNROLLED_LOOP_INDEX ) : 1.0;
		#endif
		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}
	#pragma unroll_loop_end
#endif
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )
	DirectionalLight directionalLight;
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	DirectionalLightShadow directionalLightShadow;
	#endif
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
		directionalLight = directionalLights[ i ];
		getDirectionalLightInfo( directionalLight, directLight );
		#if defined( USE_SHADOWMAP ) && ( UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS )
		directionalLightShadow = directionalLightShadows[ i ];
		directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
		#endif
		RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}
	#pragma unroll_loop_end
#endif
#if ( NUM_RECT_AREA_LIGHTS > 0 ) && defined( RE_Direct_RectArea )
	RectAreaLight rectAreaLight;
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_RECT_AREA_LIGHTS; i ++ ) {
		rectAreaLight = rectAreaLights[ i ];
		RE_Direct_RectArea( rectAreaLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	}
	#pragma unroll_loop_end
#endif
#if defined( RE_IndirectDiffuse )
	vec3 iblIrradiance = vec3( 0.0 );
	vec3 irradiance = getAmbientLightIrradiance( ambientLightColor );
	#if defined( USE_LIGHT_PROBES )
		irradiance += getLightProbeIrradiance( lightProbe, geometryNormal );
	#endif
	#if ( NUM_HEMI_LIGHTS > 0 )
		#pragma unroll_loop_start
		for ( int i = 0; i < NUM_HEMI_LIGHTS; i ++ ) {
			irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );
		}
		#pragma unroll_loop_end
	#endif
	#ifdef USE_LIGHT_PROBES_GRID
		vec3 probeWorldPos = ( ( vec4( geometryPosition, 1.0 ) - viewMatrix[ 3 ] ) * viewMatrix ).xyz;
		vec3 probeWorldNormal = transformNormalByInverseViewMatrix( geometryNormal, viewMatrix );
		irradiance += getLightProbeGridIrradiance( probeWorldPos, probeWorldNormal );
	#endif
#endif
#if defined( RE_IndirectSpecular )
	vec3 radiance = vec3( 0.0 );
	vec3 clearcoatRadiance = vec3( 0.0 );
#endif`,S1=`#if defined( RE_IndirectDiffuse )
	#ifdef USE_LIGHTMAP
		vec4 lightMapTexel = texture2D( lightMap, vLightMapUv );
		vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity;
		irradiance += lightMapIrradiance;
	#endif
	#if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
		#if defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG )
			iblIrradiance += getIBLIrradiance( geometryNormal );
		#endif
	#endif
#endif
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
	#ifdef USE_ANISOTROPY
		vec3 iblRadiance = getIBLAnisotropyRadiance( geometryViewDir, geometryNormal, material.roughness, material.anisotropyB, material.anisotropy );
	#else
		vec3 iblRadiance = getIBLRadiance( geometryViewDir, geometryNormal, material.roughness );
	#endif
	#ifdef USE_RETROREFLECTION
		#ifdef USE_ANISOTROPY
			vec3 retroIBLRadiance = getIBLAnisotropyRetroRadiance( geometryViewDir, geometryNormal, material.roughness, material.anisotropyB, material.anisotropy );
		#else
			vec3 retroIBLRadiance = getIBLRetroRadiance( geometryViewDir, geometryNormal, material.roughness );
		#endif
		iblRadiance = mix( iblRadiance, retroIBLRadiance, saturate( material.retroreflectivity ) );
	#endif
	radiance += iblRadiance;
	#ifdef USE_CLEARCOAT
		clearcoatRadiance += getIBLRadiance( geometryViewDir, geometryClearcoatNormal, material.clearcoatRoughness );
	#endif
#endif`,w1=`#if defined( RE_IndirectDiffuse )
	#if defined( LAMBERT ) || defined( PHONG )
		irradiance += iblIrradiance;
	#endif
	RE_IndirectDiffuse( irradiance, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
#endif
#if defined( RE_IndirectSpecular )
	RE_IndirectSpecular( radiance, iblIrradiance, clearcoatRadiance, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
#endif`,E1=`#ifdef USE_LIGHT_PROBES_GRID
uniform highp sampler3D probesSH;
uniform vec3 probesMin;
uniform vec3 probesMax;
uniform vec3 probesResolution;
vec3 getLightProbeGridIrradiance( vec3 worldPos, vec3 worldNormal ) {
	vec3 res = probesResolution;
	vec3 gridRange = probesMax - probesMin;
	vec3 resMinusOne = res - 1.0;
	vec3 probeSpacing = gridRange / resMinusOne;
	vec3 samplePos = worldPos + worldNormal * probeSpacing * 0.5;
	vec3 uvw = clamp( ( samplePos - probesMin ) / gridRange, 0.0, 1.0 );
	uvw = uvw * resMinusOne / res + 0.5 / res;
	float nz          = res.z;
	float paddedSlices = nz + 2.0;
	float atlasDepth  = 7.0 * paddedSlices;
	float uvZBase     = uvw.z * nz + 1.0;
	vec4 s0 = texture( probesSH, vec3( uvw.xy, ( uvZBase                       ) / atlasDepth ) );
	vec4 s1 = texture( probesSH, vec3( uvw.xy, ( uvZBase +       paddedSlices   ) / atlasDepth ) );
	vec4 s2 = texture( probesSH, vec3( uvw.xy, ( uvZBase + 2.0 * paddedSlices   ) / atlasDepth ) );
	vec4 s3 = texture( probesSH, vec3( uvw.xy, ( uvZBase + 3.0 * paddedSlices   ) / atlasDepth ) );
	vec4 s4 = texture( probesSH, vec3( uvw.xy, ( uvZBase + 4.0 * paddedSlices   ) / atlasDepth ) );
	vec4 s5 = texture( probesSH, vec3( uvw.xy, ( uvZBase + 5.0 * paddedSlices   ) / atlasDepth ) );
	vec4 s6 = texture( probesSH, vec3( uvw.xy, ( uvZBase + 6.0 * paddedSlices   ) / atlasDepth ) );
	vec3 c0 = s0.xyz;
	vec3 c1 = vec3( s0.w, s1.xy );
	vec3 c2 = vec3( s1.zw, s2.x );
	vec3 c3 = s2.yzw;
	vec3 c4 = s3.xyz;
	vec3 c5 = vec3( s3.w, s4.xy );
	vec3 c6 = vec3( s4.zw, s5.x );
	vec3 c7 = s5.yzw;
	vec3 c8 = s6.xyz;
	float x = worldNormal.x, y = worldNormal.y, z = worldNormal.z;
	vec3 result = c0 * 0.886227;
	result += c1 * 2.0 * 0.511664 * y;
	result += c2 * 2.0 * 0.511664 * z;
	result += c3 * 2.0 * 0.511664 * x;
	result += c4 * 2.0 * 0.429043 * x * y;
	result += c5 * 2.0 * 0.429043 * y * z;
	result += c6 * ( 0.743125 * z * z - 0.247708 );
	result += c7 * 2.0 * 0.429043 * x * z;
	result += c8 * 0.429043 * ( x * x - y * y );
	return max( result, vec3( 0.0 ) );
}
#endif`,T1=`#if defined( USE_LOGARITHMIC_DEPTH_BUFFER )
	gl_FragDepth = vIsPerspective == 0.0 ? gl_FragCoord.z : log2( vFragDepth ) * logDepthBufFC * 0.5;
#endif`,A1=`#if defined( USE_LOGARITHMIC_DEPTH_BUFFER )
	uniform float logDepthBufFC;
	varying float vFragDepth;
	varying float vIsPerspective;
#endif`,R1=`#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
	varying float vFragDepth;
	varying float vIsPerspective;
#endif`,C1=`#ifdef USE_LOGARITHMIC_DEPTH_BUFFER
	vFragDepth = 1.0 + gl_Position.w;
	vIsPerspective = float( isPerspectiveMatrix( projectionMatrix ) );
#endif`,I1=`#ifdef USE_MAP
	vec4 sampledDiffuseColor = texture2D( map, vMapUv );
	#ifdef DECODE_VIDEO_TEXTURE
		sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
	#endif
	diffuseColor *= sampledDiffuseColor;
#endif`,P1=`#ifdef USE_MAP
	uniform sampler2D map;
#endif`,L1=`#if defined( USE_MAP ) || defined( USE_ALPHAMAP )
	#if defined( USE_POINTS_UV )
		vec2 uv = vUv;
	#else
		vec2 uv = ( uvTransform * vec3( gl_PointCoord.x, 1.0 - gl_PointCoord.y, 1 ) ).xy;
	#endif
#endif
#ifdef USE_MAP
	diffuseColor *= texture2D( map, uv );
#endif
#ifdef USE_ALPHAMAP
	diffuseColor.a *= texture2D( alphaMap, uv ).g;
#endif`,D1=`#if defined( USE_POINTS_UV )
	varying vec2 vUv;
#else
	#if defined( USE_MAP ) || defined( USE_ALPHAMAP )
		uniform mat3 uvTransform;
	#endif
#endif
#ifdef USE_MAP
	uniform sampler2D map;
#endif
#ifdef USE_ALPHAMAP
	uniform sampler2D alphaMap;
#endif`,U1=`float metalnessFactor = metalness;
#ifdef USE_METALNESSMAP
	vec4 texelMetalness = texture2D( metalnessMap, vMetalnessMapUv );
	metalnessFactor *= texelMetalness.b;
#endif`,N1=`#ifdef USE_METALNESSMAP
	uniform sampler2D metalnessMap;
#endif`,F1=`#ifdef USE_INSTANCING_MORPH
	float morphTargetInfluences[ MORPHTARGETS_COUNT ];
	float morphTargetBaseInfluence = texelFetch( morphTexture, ivec2( 0, gl_InstanceID ), 0 ).r;
	for ( int i = 0; i < MORPHTARGETS_COUNT; i ++ ) {
		morphTargetInfluences[i] =  texelFetch( morphTexture, ivec2( i + 1, gl_InstanceID ), 0 ).r;
	}
#endif`,B1=`#if defined( USE_MORPHCOLORS )
	vColor *= morphTargetBaseInfluence;
	for ( int i = 0; i < MORPHTARGETS_COUNT; i ++ ) {
		#if defined( USE_COLOR_ALPHA )
			if ( morphTargetInfluences[ i ] != 0.0 ) vColor += getMorph( gl_VertexID, i, 2 ) * morphTargetInfluences[ i ];
		#elif defined( USE_COLOR )
			if ( morphTargetInfluences[ i ] != 0.0 ) vColor += getMorph( gl_VertexID, i, 2 ).rgb * morphTargetInfluences[ i ];
		#endif
	}
#endif`,O1=`#ifdef USE_MORPHNORMALS
	objectNormal *= morphTargetBaseInfluence;
	for ( int i = 0; i < MORPHTARGETS_COUNT; i ++ ) {
		if ( morphTargetInfluences[ i ] != 0.0 ) objectNormal += getMorph( gl_VertexID, i, 1 ).xyz * morphTargetInfluences[ i ];
	}
#endif`,z1=`#ifdef USE_MORPHTARGETS
	#ifndef USE_INSTANCING_MORPH
		uniform float morphTargetBaseInfluence;
		uniform float morphTargetInfluences[ MORPHTARGETS_COUNT ];
	#endif
	uniform sampler2DArray morphTargetsTexture;
	uniform ivec2 morphTargetsTextureSize;
	vec4 getMorph( const in int vertexIndex, const in int morphTargetIndex, const in int offset ) {
		int texelIndex = vertexIndex * MORPHTARGETS_TEXTURE_STRIDE + offset;
		int y = texelIndex / morphTargetsTextureSize.x;
		int x = texelIndex - y * morphTargetsTextureSize.x;
		ivec3 morphUV = ivec3( x, y, morphTargetIndex );
		return texelFetch( morphTargetsTexture, morphUV, 0 );
	}
#endif`,k1=`#ifdef USE_MORPHTARGETS
	transformed *= morphTargetBaseInfluence;
	for ( int i = 0; i < MORPHTARGETS_COUNT; i ++ ) {
		if ( morphTargetInfluences[ i ] != 0.0 ) transformed += getMorph( gl_VertexID, i, 0 ).xyz * morphTargetInfluences[ i ];
	}
#endif`,H1=`float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
#ifdef FLAT_SHADED
	vec3 fdx = dFdx( vViewPosition );
	vec3 fdy = dFdy( vViewPosition );
	vec3 normal = normalize( cross( fdx, fdy ) );
#else
	vec3 normal = normalize( vNormal );
	#ifdef DOUBLE_SIDED
		normal *= faceDirection;
	#endif
#endif
#if defined( USE_NORMALMAP_TANGENTSPACE ) || defined( USE_CLEARCOAT_NORMALMAP ) || defined( USE_ANISOTROPY )
	#ifdef USE_TANGENT
		mat3 tbn = mat3( normalize( vTangent ), normalize( vBitangent ), normal );
	#else
		mat3 tbn = getTangentFrame( - vViewPosition, normal,
		#if defined( USE_NORMALMAP )
			vNormalMapUv
		#elif defined( USE_CLEARCOAT_NORMALMAP )
			vClearcoatNormalMapUv
		#else
			vUv
		#endif
		);
	#endif
	#ifdef DOUBLE_SIDED
		tbn[0] *= faceDirection;
		tbn[1] *= faceDirection;
	#endif
#endif
#ifdef USE_CLEARCOAT_NORMALMAP
	#ifdef USE_TANGENT
		mat3 tbn2 = mat3( normalize( vTangent ), normalize( vBitangent ), normal );
	#else
		mat3 tbn2 = getTangentFrame( - vViewPosition, normal, vClearcoatNormalMapUv );
	#endif
	#ifdef DOUBLE_SIDED
		tbn2[0] *= faceDirection;
		tbn2[1] *= faceDirection;
	#endif
#endif
vec3 nonPerturbedNormal = normal;`,V1=`#ifdef USE_NORMALMAP_OBJECTSPACE
	normal = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
	#ifdef FLIP_SIDED
		normal = - normal;
	#endif
	#ifdef DOUBLE_SIDED
		normal = normal * faceDirection;
	#endif
	normal = normalize( normalMatrix * normal );
#elif defined( USE_NORMALMAP_TANGENTSPACE )
	vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
	#if defined( USE_PACKED_NORMALMAP )
		mapN = vec3( mapN.xy, sqrt( saturate( 1.0 - dot( mapN.xy, mapN.xy ) ) ) );
	#endif
	mapN.xy *= normalScale;
	normal = normalize( tbn * mapN );
#elif defined( USE_BUMPMAP )
	normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
#endif`,G1=`#ifndef FLAT_SHADED
	varying vec3 vNormal;
	#ifdef USE_TANGENT
		varying vec3 vTangent;
		varying vec3 vBitangent;
	#endif
#endif`,W1=`#ifndef FLAT_SHADED
	varying vec3 vNormal;
	#ifdef USE_TANGENT
		varying vec3 vTangent;
		varying vec3 vBitangent;
	#endif
#endif`,X1=`#ifndef FLAT_SHADED
	vNormal = normalize( transformedNormal );
	#ifdef USE_TANGENT
		vTangent = normalize( transformedTangent );
		vBitangent = normalize( cross( vNormal, vTangent ) * tangent.w );
		#ifdef FLIP_SIDED
			vBitangent = - vBitangent;
		#endif
	#endif
#endif`,q1=`#ifdef USE_NORMALMAP
	uniform sampler2D normalMap;
	uniform vec2 normalScale;
#endif
#ifdef USE_NORMALMAP_OBJECTSPACE
	uniform mat3 normalMatrix;
#endif
#if ! defined ( USE_TANGENT ) && ( defined ( USE_NORMALMAP_TANGENTSPACE ) || defined ( USE_CLEARCOAT_NORMALMAP ) || defined( USE_ANISOTROPY ) )
	mat3 getTangentFrame( vec3 eye_pos, vec3 surf_norm, vec2 uv ) {
		vec3 q0 = dFdx( eye_pos.xyz );
		vec3 q1 = dFdy( eye_pos.xyz );
		vec2 st0 = dFdx( uv.st );
		vec2 st1 = dFdy( uv.st );
		vec3 N = surf_norm;
		vec3 q1perp = cross( q1, N );
		vec3 q0perp = cross( N, q0 );
		vec3 T = q1perp * st0.x + q0perp * st1.x;
		vec3 B = q1perp * st0.y + q0perp * st1.y;
		float det = max( dot( T, T ), dot( B, B ) );
		float scale = ( det == 0.0 ) ? 0.0 : inversesqrt( det );
		return mat3( T * scale, B * scale, N );
	}
#endif`,Y1=`#ifdef USE_CLEARCOAT
	vec3 clearcoatNormal = nonPerturbedNormal;
#endif`,$1=`#ifdef USE_CLEARCOAT_NORMALMAP
	vec3 clearcoatMapN = texture2D( clearcoatNormalMap, vClearcoatNormalMapUv ).xyz * 2.0 - 1.0;
	clearcoatMapN.xy *= clearcoatNormalScale;
	clearcoatNormal = normalize( tbn2 * clearcoatMapN );
#endif`,Z1=`#ifdef USE_CLEARCOATMAP
	uniform sampler2D clearcoatMap;
#endif
#ifdef USE_CLEARCOAT_NORMALMAP
	uniform sampler2D clearcoatNormalMap;
	uniform vec2 clearcoatNormalScale;
#endif
#ifdef USE_CLEARCOAT_ROUGHNESSMAP
	uniform sampler2D clearcoatRoughnessMap;
#endif`,J1=`#ifdef USE_IRIDESCENCEMAP
	uniform sampler2D iridescenceMap;
#endif
#ifdef USE_IRIDESCENCE_THICKNESSMAP
	uniform sampler2D iridescenceThicknessMap;
#endif`,K1=`#ifdef OPAQUE
diffuseColor.a = 1.0;
#endif
#ifdef USE_TRANSMISSION
diffuseColor.a *= material.transmissionAlpha;
#endif
gl_FragColor = vec4( outgoingLight, diffuseColor.a );`,j1=`vec3 packNormalToRGB( const in vec3 normal ) {
	return normalize( normal ) * 0.5 + 0.5;
}
vec3 unpackRGBToNormal( const in vec3 rgb ) {
	return 2.0 * rgb.xyz - 1.0;
}
const float PackUpscale = 256. / 255.;const float UnpackDownscale = 255. / 256.;const float ShiftRight8 = 1. / 256.;
const float Inv255 = 1. / 255.;
const vec4 PackFactors = vec4( 1.0, 256.0, 256.0 * 256.0, 256.0 * 256.0 * 256.0 );
const vec2 UnpackFactors2 = vec2( UnpackDownscale, 1.0 / PackFactors.g );
const vec3 UnpackFactors3 = vec3( UnpackDownscale / PackFactors.rg, 1.0 / PackFactors.b );
const vec4 UnpackFactors4 = vec4( UnpackDownscale / PackFactors.rgb, 1.0 / PackFactors.a );
vec4 packDepthToRGBA( const in float v ) {
	if( v <= 0.0 )
		return vec4( 0., 0., 0., 0. );
	if( v >= 1.0 )
		return vec4( 1., 1., 1., 1. );
	float vuf;
	float af = modf( v * PackFactors.a, vuf );
	float bf = modf( vuf * ShiftRight8, vuf );
	float gf = modf( vuf * ShiftRight8, vuf );
	return vec4( vuf * Inv255, gf * PackUpscale, bf * PackUpscale, af );
}
vec3 packDepthToRGB( const in float v ) {
	if( v <= 0.0 )
		return vec3( 0., 0., 0. );
	if( v >= 1.0 )
		return vec3( 1., 1., 1. );
	float vuf;
	float bf = modf( v * PackFactors.b, vuf );
	float gf = modf( vuf * ShiftRight8, vuf );
	return vec3( vuf * Inv255, gf * PackUpscale, bf );
}
vec2 packDepthToRG( const in float v ) {
	if( v <= 0.0 )
		return vec2( 0., 0. );
	if( v >= 1.0 )
		return vec2( 1., 1. );
	float vuf;
	float gf = modf( v * 256., vuf );
	return vec2( vuf * Inv255, gf );
}
float unpackRGBAToDepth( const in vec4 v ) {
	return dot( v, UnpackFactors4 );
}
float unpackRGBToDepth( const in vec3 v ) {
	return dot( v, UnpackFactors3 );
}
float unpackRGToDepth( const in vec2 v ) {
	return v.r * UnpackFactors2.r + v.g * UnpackFactors2.g;
}
vec4 pack2HalfToRGBA( const in vec2 v ) {
	vec4 r = vec4( v.x, fract( v.x * 255.0 ), v.y, fract( v.y * 255.0 ) );
	return vec4( r.x - r.y / 255.0, r.y, r.z - r.w / 255.0, r.w );
}
vec2 unpackRGBATo2Half( const in vec4 v ) {
	return vec2( v.x + ( v.y / 255.0 ), v.z + ( v.w / 255.0 ) );
}
float viewZToOrthographicDepth( const in float viewZ, const in float near, const in float far ) {
	return ( viewZ + near ) / ( near - far );
}
float orthographicDepthToViewZ( const in float depth, const in float near, const in float far ) {
	#ifdef USE_REVERSED_DEPTH_BUFFER
	
		return depth * ( far - near ) - far;
	#else
		return depth * ( near - far ) - near;
	#endif
}
float viewZToPerspectiveDepth( const in float viewZ, const in float near, const in float far ) {
	return ( ( near + viewZ ) * far ) / ( ( far - near ) * viewZ );
}
float perspectiveDepthToViewZ( const in float depth, const in float near, const in float far ) {
	
	#ifdef USE_REVERSED_DEPTH_BUFFER
		return ( near * far ) / ( ( near - far ) * depth - near );
	#else
		return ( near * far ) / ( ( far - near ) * depth - far );
	#endif
}`,Q1=`#ifdef PREMULTIPLIED_ALPHA
	gl_FragColor.rgb *= gl_FragColor.a;
#endif`,tm=`vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
	mvPosition = batchingMatrix * mvPosition;
#endif
#ifdef USE_INSTANCING
	mvPosition = instanceMatrix * mvPosition;
#endif
mvPosition = modelViewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;`,em=`#ifdef DITHERING
	gl_FragColor.rgb = dithering( gl_FragColor.rgb );
#endif`,nm=`#ifdef DITHERING
	vec3 dithering( vec3 color ) {
		float grid_position = rand( gl_FragCoord.xy );
		vec3 dither_shift_RGB = vec3( 0.25 / 255.0, -0.25 / 255.0, 0.25 / 255.0 );
		dither_shift_RGB = mix( 2.0 * dither_shift_RGB, -2.0 * dither_shift_RGB, grid_position );
		return color + dither_shift_RGB;
	}
#endif`,im=`float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
	vec4 texelRoughness = texture2D( roughnessMap, vRoughnessMapUv );
	roughnessFactor *= texelRoughness.g;
#endif`,sm=`#ifdef USE_ROUGHNESSMAP
	uniform sampler2D roughnessMap;
#endif`,rm=`#if NUM_SPOT_LIGHT_COORDS > 0
	varying vec4 vSpotLightCoord[ NUM_SPOT_LIGHT_COORDS ];
#endif
#if NUM_SPOT_LIGHT_MAPS > 0
	uniform sampler2D spotLightMap[ NUM_SPOT_LIGHT_MAPS ];
#endif
#ifdef USE_SHADOWMAP
	#if NUM_SUN_LIGHT_SHADOWS > 0
		#define SUN_LIGHT_CASCADES 2
		#if defined( SHADOWMAP_TYPE_PCF )
			uniform sampler2DShadow sunShadowMap[ NUM_SUN_LIGHT_SHADOWS ];
		#else
			uniform sampler2D sunShadowMap[ NUM_SUN_LIGHT_SHADOWS ];
		#endif
		uniform mat4 sunShadowMatrix[ NUM_SUN_LIGHT_SHADOWS * SUN_LIGHT_CASCADES ];
		uniform vec4 sunShadowCascade[ NUM_SUN_LIGHT_SHADOWS * SUN_LIGHT_CASCADES ];
		varying vec4 vSunShadowWorldPosition;
		varying vec3 vSunShadowWorldNormal;
		struct SunLightShadow {
			float shadowIntensity;
			float shadowBias;
			float shadowNormalBias;
			float shadowRadius;
			vec2 shadowMapSize;
		};
		uniform SunLightShadow sunLightShadows[ NUM_SUN_LIGHT_SHADOWS ];
	#endif
	#if NUM_DIR_LIGHT_SHADOWS > 0
		#if defined( SHADOWMAP_TYPE_PCF )
			uniform sampler2DShadow directionalShadowMap[ NUM_DIR_LIGHT_SHADOWS ];
		#else
			uniform sampler2D directionalShadowMap[ NUM_DIR_LIGHT_SHADOWS ];
		#endif
		varying vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];
		struct DirectionalLightShadow {
			float shadowIntensity;
			float shadowBias;
			float shadowNormalBias;
			float shadowRadius;
			vec2 shadowMapSize;
		};
		uniform DirectionalLightShadow directionalLightShadows[ NUM_DIR_LIGHT_SHADOWS ];
	#endif
	#if NUM_SPOT_LIGHT_SHADOWS > 0
		#if defined( SHADOWMAP_TYPE_PCF )
			uniform sampler2DShadow spotShadowMap[ NUM_SPOT_LIGHT_SHADOWS ];
		#else
			uniform sampler2D spotShadowMap[ NUM_SPOT_LIGHT_SHADOWS ];
		#endif
		struct SpotLightShadow {
			float shadowIntensity;
			float shadowBias;
			float shadowNormalBias;
			float shadowRadius;
			vec2 shadowMapSize;
		};
		uniform SpotLightShadow spotLightShadows[ NUM_SPOT_LIGHT_SHADOWS ];
	#endif
	#if NUM_POINT_LIGHT_SHADOWS > 0
		#if defined( SHADOWMAP_TYPE_PCF )
			uniform samplerCubeShadow pointShadowMap[ NUM_POINT_LIGHT_SHADOWS ];
		#elif defined( SHADOWMAP_TYPE_BASIC )
			uniform samplerCube pointShadowMap[ NUM_POINT_LIGHT_SHADOWS ];
		#endif
		varying vec4 vPointShadowCoord[ NUM_POINT_LIGHT_SHADOWS ];
		struct PointLightShadow {
			float shadowIntensity;
			float shadowBias;
			float shadowNormalBias;
			float shadowRadius;
			vec2 shadowMapSize;
			float shadowCameraNear;
			float shadowCameraFar;
		};
		uniform PointLightShadow pointLightShadows[ NUM_POINT_LIGHT_SHADOWS ];
	#endif
	#if defined( SHADOWMAP_TYPE_PCF )
		float interleavedGradientNoise( vec2 position ) {
			return fract( 52.9829189 * fract( dot( position, vec2( 0.06711056, 0.00583715 ) ) ) );
		}
		vec2 vogelDiskSample( int sampleIndex, int samplesCount, float phi ) {
			const float goldenAngle = 2.399963229728653;
			float r = sqrt( ( float( sampleIndex ) + 0.5 ) / float( samplesCount ) );
			float theta = float( sampleIndex ) * goldenAngle + phi;
			return vec2( cos( theta ), sin( theta ) ) * r;
		}
	#endif
	#if defined( SHADOWMAP_TYPE_PCF )
		float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
			float shadow = 1.0;
			shadowCoord.xyz /= shadowCoord.w;
			shadowCoord.z += shadowBias;
			bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
			bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
			if ( frustumTest ) {
				vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
				float radius = shadowRadius * texelSize.x;
				float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
				shadow = (
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 0, 5, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 1, 5, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 2, 5, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 3, 5, phi ) * radius, shadowCoord.z ) ) +
					texture( shadowMap, vec3( shadowCoord.xy + vogelDiskSample( 4, 5, phi ) * radius, shadowCoord.z ) )
				) * 0.2;
			}
			return mix( 1.0, shadow, shadowIntensity );
		}
	#elif defined( SHADOWMAP_TYPE_VSM )
		float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
			float shadow = 1.0;
			shadowCoord.xyz /= shadowCoord.w;
			#ifdef USE_REVERSED_DEPTH_BUFFER
				shadowCoord.z -= shadowBias;
			#else
				shadowCoord.z += shadowBias;
			#endif
			bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
			bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
			if ( frustumTest ) {
				vec2 distribution = texture2D( shadowMap, shadowCoord.xy ).rg;
				float mean = distribution.x;
				float variance = distribution.y * distribution.y;
				#ifdef USE_REVERSED_DEPTH_BUFFER
					float hard_shadow = step( mean, shadowCoord.z );
				#else
					float hard_shadow = step( shadowCoord.z, mean );
				#endif
				
				if ( hard_shadow == 1.0 ) {
					shadow = 1.0;
				} else {
					variance = max( variance, 0.0000001 );
					float d = shadowCoord.z - mean;
					float p_max = variance / ( variance + d * d );
					p_max = clamp( ( p_max - 0.3 ) / 0.65, 0.0, 1.0 );
					shadow = max( hard_shadow, p_max );
				}
			}
			return mix( 1.0, shadow, shadowIntensity );
		}
	#else
		float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
			float shadow = 1.0;
			shadowCoord.xyz /= shadowCoord.w;
			#ifdef USE_REVERSED_DEPTH_BUFFER
				shadowCoord.z -= shadowBias;
			#else
				shadowCoord.z += shadowBias;
			#endif
			bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
			bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
			if ( frustumTest ) {
				float depth = texture2D( shadowMap, shadowCoord.xy ).r;
				#ifdef USE_REVERSED_DEPTH_BUFFER
					shadow = step( depth, shadowCoord.z );
				#else
					shadow = step( shadowCoord.z, depth );
				#endif
			}
			return mix( 1.0, shadow, shadowIntensity );
		}
	#endif
	#if NUM_SUN_LIGHT_SHADOWS > 0
		float getSunShadow(
			#if defined( SHADOWMAP_TYPE_PCF )
				sampler2DShadow shadowMap,
			#else
				sampler2D shadowMap,
			#endif
			SunLightShadow sunLightShadow,
			int shadowIndex
		) {
			vec4 shadowWorldPosition = vec4( vSunShadowWorldPosition.xyz + vSunShadowWorldNormal * sunLightShadow.shadowNormalBias, 1.0 );
			float viewDepth = vSunShadowWorldPosition.w;
			int cascadeOffset = shadowIndex * SUN_LIGHT_CASCADES;
			float shadow = 1.0;
			for ( int i = SUN_LIGHT_CASCADES - 1; i >= 0; i -- ) {
				vec4 cascade = sunShadowCascade[ cascadeOffset + i ];
				if ( viewDepth >= cascade.x && viewDepth < cascade.y ) {
					float cascadeShadow = getShadow(
						shadowMap,
						sunLightShadow.shadowMapSize,
						sunLightShadow.shadowIntensity,
						sunLightShadow.shadowBias,
						sunLightShadow.shadowRadius,
						sunShadowMatrix[ cascadeOffset + i ] * shadowWorldPosition
					);
					shadow = mix( cascadeShadow, shadow, smoothstep( cascade.z, cascade.y, viewDepth ) );
				}
			}
			return shadow;
		}
	#endif
	#if NUM_POINT_LIGHT_SHADOWS > 0
	#if defined( SHADOWMAP_TYPE_PCF )
	float getPointShadow( samplerCubeShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord, float shadowCameraNear, float shadowCameraFar ) {
		float shadow = 1.0;
		vec3 lightToPosition = shadowCoord.xyz;
		vec3 bd3D = normalize( lightToPosition );
		vec3 absVec = abs( lightToPosition );
		float viewSpaceZ = max( max( absVec.x, absVec.y ), absVec.z );
		if ( viewSpaceZ - shadowCameraFar <= 0.0 && viewSpaceZ - shadowCameraNear >= 0.0 ) {
			#ifdef USE_REVERSED_DEPTH_BUFFER
				float dp = ( shadowCameraNear * ( shadowCameraFar - viewSpaceZ ) ) / ( viewSpaceZ * ( shadowCameraFar - shadowCameraNear ) );
				dp -= shadowBias;
			#else
				float dp = ( shadowCameraFar * ( viewSpaceZ - shadowCameraNear ) ) / ( viewSpaceZ * ( shadowCameraFar - shadowCameraNear ) );
				dp += shadowBias;
			#endif
			float texelSize = shadowRadius / shadowMapSize.x;
			vec3 absDir = abs( bd3D );
			vec3 tangent = absDir.x > absDir.z ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 );
			tangent = normalize( cross( bd3D, tangent ) );
			vec3 bitangent = cross( bd3D, tangent );
			float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
			vec2 sample0 = vogelDiskSample( 0, 5, phi );
			vec2 sample1 = vogelDiskSample( 1, 5, phi );
			vec2 sample2 = vogelDiskSample( 2, 5, phi );
			vec2 sample3 = vogelDiskSample( 3, 5, phi );
			vec2 sample4 = vogelDiskSample( 4, 5, phi );
			shadow = (
				texture( shadowMap, vec4( bd3D + ( tangent * sample0.x + bitangent * sample0.y ) * texelSize, dp ) ) +
				texture( shadowMap, vec4( bd3D + ( tangent * sample1.x + bitangent * sample1.y ) * texelSize, dp ) ) +
				texture( shadowMap, vec4( bd3D + ( tangent * sample2.x + bitangent * sample2.y ) * texelSize, dp ) ) +
				texture( shadowMap, vec4( bd3D + ( tangent * sample3.x + bitangent * sample3.y ) * texelSize, dp ) ) +
				texture( shadowMap, vec4( bd3D + ( tangent * sample4.x + bitangent * sample4.y ) * texelSize, dp ) )
			) * 0.2;
		}
		return mix( 1.0, shadow, shadowIntensity );
	}
	#elif defined( SHADOWMAP_TYPE_BASIC )
	float getPointShadow( samplerCube shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord, float shadowCameraNear, float shadowCameraFar ) {
		float shadow = 1.0;
		vec3 lightToPosition = shadowCoord.xyz;
		vec3 absVec = abs( lightToPosition );
		float viewSpaceZ = max( max( absVec.x, absVec.y ), absVec.z );
		if ( viewSpaceZ - shadowCameraFar <= 0.0 && viewSpaceZ - shadowCameraNear >= 0.0 ) {
			float dp = ( shadowCameraFar * ( viewSpaceZ - shadowCameraNear ) ) / ( viewSpaceZ * ( shadowCameraFar - shadowCameraNear ) );
			dp += shadowBias;
			vec3 bd3D = normalize( lightToPosition );
			float depth = textureCube( shadowMap, bd3D ).r;
			#ifdef USE_REVERSED_DEPTH_BUFFER
				depth = 1.0 - depth;
			#endif
			shadow = step( dp, depth );
		}
		return mix( 1.0, shadow, shadowIntensity );
	}
	#endif
	#endif
#endif`,om=`#if NUM_SPOT_LIGHT_COORDS > 0
	uniform mat4 spotLightMatrix[ NUM_SPOT_LIGHT_COORDS ];
	varying vec4 vSpotLightCoord[ NUM_SPOT_LIGHT_COORDS ];
#endif
#ifdef USE_SHADOWMAP
	#if NUM_SUN_LIGHT_SHADOWS > 0
		varying vec4 vSunShadowWorldPosition;
		varying vec3 vSunShadowWorldNormal;
	#endif
	#if NUM_DIR_LIGHT_SHADOWS > 0
		uniform mat4 directionalShadowMatrix[ NUM_DIR_LIGHT_SHADOWS ];
		varying vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];
		struct DirectionalLightShadow {
			float shadowIntensity;
			float shadowBias;
			float shadowNormalBias;
			float shadowRadius;
			vec2 shadowMapSize;
		};
		uniform DirectionalLightShadow directionalLightShadows[ NUM_DIR_LIGHT_SHADOWS ];
	#endif
	#if NUM_SPOT_LIGHT_SHADOWS > 0
		struct SpotLightShadow {
			float shadowIntensity;
			float shadowBias;
			float shadowNormalBias;
			float shadowRadius;
			vec2 shadowMapSize;
		};
		uniform SpotLightShadow spotLightShadows[ NUM_SPOT_LIGHT_SHADOWS ];
	#endif
	#if NUM_POINT_LIGHT_SHADOWS > 0
		uniform mat4 pointShadowMatrix[ NUM_POINT_LIGHT_SHADOWS ];
		varying vec4 vPointShadowCoord[ NUM_POINT_LIGHT_SHADOWS ];
		struct PointLightShadow {
			float shadowIntensity;
			float shadowBias;
			float shadowNormalBias;
			float shadowRadius;
			vec2 shadowMapSize;
			float shadowCameraNear;
			float shadowCameraFar;
		};
		uniform PointLightShadow pointLightShadows[ NUM_POINT_LIGHT_SHADOWS ];
	#endif
#endif`,am=`#if ( defined( USE_SHADOWMAP ) && ( NUM_DIR_LIGHT_SHADOWS > 0 || NUM_SUN_LIGHT_SHADOWS > 0 || NUM_POINT_LIGHT_SHADOWS > 0 ) ) || ( NUM_SPOT_LIGHT_COORDS > 0 )
	#ifdef HAS_NORMAL
		vec3 shadowWorldNormal = transformNormalByInverseViewMatrix( transformedNormal, viewMatrix );
	#else
		vec3 shadowWorldNormal = vec3( 0.0 );
	#endif
	vec4 shadowWorldPosition;
#endif
#if defined( USE_SHADOWMAP )
	#if NUM_SUN_LIGHT_SHADOWS > 0
		vSunShadowWorldPosition = vec4( worldPosition.xyz, - mvPosition.z );
		vSunShadowWorldNormal = shadowWorldNormal;
	#endif
	#if NUM_DIR_LIGHT_SHADOWS > 0
		#pragma unroll_loop_start
		for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
			shadowWorldPosition = worldPosition + vec4( shadowWorldNormal * directionalLightShadows[ i ].shadowNormalBias, 0 );
			vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * shadowWorldPosition;
		}
		#pragma unroll_loop_end
	#endif
	#if NUM_POINT_LIGHT_SHADOWS > 0
		#pragma unroll_loop_start
		for ( int i = 0; i < NUM_POINT_LIGHT_SHADOWS; i ++ ) {
			shadowWorldPosition = worldPosition + vec4( shadowWorldNormal * pointLightShadows[ i ].shadowNormalBias, 0 );
			vPointShadowCoord[ i ] = pointShadowMatrix[ i ] * shadowWorldPosition;
		}
		#pragma unroll_loop_end
	#endif
#endif
#if NUM_SPOT_LIGHT_COORDS > 0
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_SPOT_LIGHT_COORDS; i ++ ) {
		shadowWorldPosition = worldPosition;
		#if ( defined( USE_SHADOWMAP ) && UNROLLED_LOOP_INDEX < NUM_SPOT_LIGHT_SHADOWS )
			shadowWorldPosition.xyz += shadowWorldNormal * spotLightShadows[ i ].shadowNormalBias;
		#endif
		vSpotLightCoord[ i ] = spotLightMatrix[ i ] * shadowWorldPosition;
	}
	#pragma unroll_loop_end
#endif`,lm=`float getShadowMask() {
	float shadow = 1.0;
	#ifdef USE_SHADOWMAP
	#if NUM_SUN_LIGHT_SHADOWS > 0
	SunLightShadow sunLight;
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_SUN_LIGHT_SHADOWS; i ++ ) {
		sunLight = sunLightShadows[ i ];
		shadow *= receiveShadow ? getSunShadow( sunShadowMap[ i ], sunLight, UNROLLED_LOOP_INDEX ) : 1.0;
	}
	#pragma unroll_loop_end
	#endif
	#if NUM_DIR_LIGHT_SHADOWS > 0
	DirectionalLightShadow directionalLight;
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		directionalLight = directionalLightShadows[ i ];
		shadow *= receiveShadow ? getShadow( directionalShadowMap[ i ], directionalLight.shadowMapSize, directionalLight.shadowIntensity, directionalLight.shadowBias, directionalLight.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
	}
	#pragma unroll_loop_end
	#endif
	#if NUM_SPOT_LIGHT_SHADOWS > 0
	SpotLightShadow spotLight;
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_SPOT_LIGHT_SHADOWS; i ++ ) {
		spotLight = spotLightShadows[ i ];
		shadow *= receiveShadow ? getShadow( spotShadowMap[ i ], spotLight.shadowMapSize, spotLight.shadowIntensity, spotLight.shadowBias, spotLight.shadowRadius, vSpotLightCoord[ i ] ) : 1.0;
	}
	#pragma unroll_loop_end
	#endif
	#if NUM_POINT_LIGHT_SHADOWS > 0 && ( defined( SHADOWMAP_TYPE_PCF ) || defined( SHADOWMAP_TYPE_BASIC ) )
	PointLightShadow pointLight;
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_POINT_LIGHT_SHADOWS; i ++ ) {
		pointLight = pointLightShadows[ i ];
		shadow *= receiveShadow ? getPointShadow( pointShadowMap[ i ], pointLight.shadowMapSize, pointLight.shadowIntensity, pointLight.shadowBias, pointLight.shadowRadius, vPointShadowCoord[ i ], pointLight.shadowCameraNear, pointLight.shadowCameraFar ) : 1.0;
	}
	#pragma unroll_loop_end
	#endif
	#endif
	return shadow;
}`,cm=`#ifdef USE_SKINNING
	mat4 boneMatX = getBoneMatrix( skinIndex.x );
	mat4 boneMatY = getBoneMatrix( skinIndex.y );
	mat4 boneMatZ = getBoneMatrix( skinIndex.z );
	mat4 boneMatW = getBoneMatrix( skinIndex.w );
#endif`,um=`#ifdef USE_SKINNING
	uniform mat4 bindMatrix;
	uniform mat4 bindMatrixInverse;
	uniform highp sampler2D boneTexture;
	mat4 getBoneMatrix( const in float i ) {
		int size = textureSize( boneTexture, 0 ).x;
		int j = int( i ) * 4;
		int x = j % size;
		int y = j / size;
		vec4 v1 = texelFetch( boneTexture, ivec2( x, y ), 0 );
		vec4 v2 = texelFetch( boneTexture, ivec2( x + 1, y ), 0 );
		vec4 v3 = texelFetch( boneTexture, ivec2( x + 2, y ), 0 );
		vec4 v4 = texelFetch( boneTexture, ivec2( x + 3, y ), 0 );
		return mat4( v1, v2, v3, v4 );
	}
#endif`,hm=`#ifdef USE_SKINNING
	vec4 skinVertex = bindMatrix * vec4( transformed, 1.0 );
	vec4 skinned = vec4( 0.0 );
	skinned += boneMatX * skinVertex * skinWeight.x;
	skinned += boneMatY * skinVertex * skinWeight.y;
	skinned += boneMatZ * skinVertex * skinWeight.z;
	skinned += boneMatW * skinVertex * skinWeight.w;
	transformed = ( bindMatrixInverse * skinned ).xyz;
#endif`,dm=`#ifdef USE_SKINNING
	mat4 skinMatrix = mat4( 0.0 );
	skinMatrix += skinWeight.x * boneMatX;
	skinMatrix += skinWeight.y * boneMatY;
	skinMatrix += skinWeight.z * boneMatZ;
	skinMatrix += skinWeight.w * boneMatW;
	skinMatrix = bindMatrixInverse * skinMatrix * bindMatrix;
	objectNormal = vec4( skinMatrix * vec4( objectNormal, 0.0 ) ).xyz;
	#ifdef USE_TANGENT
		objectTangent = vec4( skinMatrix * vec4( objectTangent, 0.0 ) ).xyz;
	#endif
#endif`,fm=`float specularStrength;
#ifdef USE_SPECULARMAP
	vec4 texelSpecular = texture2D( specularMap, vSpecularMapUv );
	specularStrength = texelSpecular.r;
#else
	specularStrength = 1.0;
#endif`,pm=`#ifdef USE_SPECULARMAP
	uniform sampler2D specularMap;
#endif`,mm=`#if defined( TONE_MAPPING )
	gl_FragColor.rgb = toneMapping( gl_FragColor.rgb );
#endif`,gm=`#ifndef saturate
#define saturate( a ) clamp( a, 0.0, 1.0 )
#endif
uniform float toneMappingExposure;
vec3 LinearToneMapping( vec3 color ) {
	return saturate( toneMappingExposure * color );
}
vec3 ReinhardToneMapping( vec3 color ) {
	color *= toneMappingExposure;
	return saturate( color / ( vec3( 1.0 ) + color ) );
}
vec3 CineonToneMapping( vec3 color ) {
	color *= toneMappingExposure;
	color = max( vec3( 0.0 ), color - 0.004 );
	return pow( ( color * ( 6.2 * color + 0.5 ) ) / ( color * ( 6.2 * color + 1.7 ) + 0.06 ), vec3( 2.2 ) );
}
vec3 RRTAndODTFit( vec3 v ) {
	vec3 a = v * ( v + 0.0245786 ) - 0.000090537;
	vec3 b = v * ( 0.983729 * v + 0.4329510 ) + 0.238081;
	return a / b;
}
vec3 ACESFilmicToneMapping( vec3 color ) {
	const mat3 ACESInputMat = mat3(
		vec3( 0.59719, 0.07600, 0.02840 ),		vec3( 0.35458, 0.90834, 0.13383 ),
		vec3( 0.04823, 0.01566, 0.83777 )
	);
	const mat3 ACESOutputMat = mat3(
		vec3(  1.60475, -0.10208, -0.00327 ),		vec3( -0.53108,  1.10813, -0.07276 ),
		vec3( -0.07367, -0.00605,  1.07602 )
	);
	color *= toneMappingExposure / 0.6;
	color = ACESInputMat * color;
	color = RRTAndODTFit( color );
	color = ACESOutputMat * color;
	return saturate( color );
}
const mat3 LINEAR_REC2020_TO_LINEAR_SRGB = mat3(
	vec3( 1.6605, - 0.1246, - 0.0182 ),
	vec3( - 0.5876, 1.1329, - 0.1006 ),
	vec3( - 0.0728, - 0.0083, 1.1187 )
);
const mat3 LINEAR_SRGB_TO_LINEAR_REC2020 = mat3(
	vec3( 0.6274, 0.0691, 0.0164 ),
	vec3( 0.3293, 0.9195, 0.0880 ),
	vec3( 0.0433, 0.0113, 0.8956 )
);
vec3 agxDefaultContrastApprox( vec3 x ) {
	vec3 x2 = x * x;
	vec3 x4 = x2 * x2;
	return + 15.5 * x4 * x2
		- 40.14 * x4 * x
		+ 31.96 * x4
		- 6.868 * x2 * x
		+ 0.4298 * x2
		+ 0.1191 * x
		- 0.00232;
}
vec3 AgXToneMapping( vec3 color ) {
	const mat3 AgXInsetMatrix = mat3(
		vec3( 0.856627153315983, 0.137318972929847, 0.11189821299995 ),
		vec3( 0.0951212405381588, 0.761241990602591, 0.0767994186031903 ),
		vec3( 0.0482516061458583, 0.101439036467562, 0.811302368396859 )
	);
	const mat3 AgXOutsetMatrix = mat3(
		vec3( 1.1271005818144368, - 0.1413297634984383, - 0.14132976349843826 ),
		vec3( - 0.11060664309660323, 1.157823702216272, - 0.11060664309660294 ),
		vec3( - 0.016493938717834573, - 0.016493938717834257, 1.2519364065950405 )
	);
	const float AgxMinEv = - 12.47393;	const float AgxMaxEv = 4.026069;
	color *= toneMappingExposure;
	color = LINEAR_SRGB_TO_LINEAR_REC2020 * color;
	color = AgXInsetMatrix * color;
	color = max( color, 1e-10 );	color = log2( color );
	color = ( color - AgxMinEv ) / ( AgxMaxEv - AgxMinEv );
	color = clamp( color, 0.0, 1.0 );
	color = agxDefaultContrastApprox( color );
	color = AgXOutsetMatrix * color;
	color = pow( max( vec3( 0.0 ), color ), vec3( 2.2 ) );
	color = LINEAR_REC2020_TO_LINEAR_SRGB * color;
	color = clamp( color, 0.0, 1.0 );
	return color;
}
vec3 NeutralToneMapping( vec3 color ) {
	const float StartCompression = 0.8 - 0.04;
	const float Desaturation = 0.15;
	color *= toneMappingExposure;
	float x = min( color.r, min( color.g, color.b ) );
	float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
	color -= offset;
	float peak = max( color.r, max( color.g, color.b ) );
	if ( peak < StartCompression ) return color;
	float d = 1. - StartCompression;
	float newPeak = 1. - d * d / ( peak + d - StartCompression );
	color *= newPeak / peak;
	float g = 1. - 1. / ( Desaturation * ( peak - newPeak ) + 1. );
	return mix( color, vec3( newPeak ), g );
}
vec3 CustomToneMapping( vec3 color ) { return color; }`,xm=`#ifdef USE_TRANSMISSION
	material.transmission = transmission;
	material.transmissionAlpha = 1.0;
	material.thickness = thickness;
	material.attenuationDistance = attenuationDistance;
	material.attenuationColor = attenuationColor;
	#ifdef USE_TRANSMISSIONMAP
		material.transmission *= texture2D( transmissionMap, vTransmissionMapUv ).r;
	#endif
	#ifdef USE_THICKNESSMAP
		material.thickness *= texture2D( thicknessMap, vThicknessMapUv ).g;
	#endif
	vec3 pos = vWorldPosition;
	vec3 v = normalize( cameraPosition - pos );
	vec3 n = transformNormalByInverseViewMatrix( normal, viewMatrix );
	vec4 transmitted = getIBLVolumeRefraction(
		n, v, material.roughness, material.diffuseContribution, material.specularColorBlended, material.specularF90,
		pos, modelMatrix, viewMatrix, projectionMatrix, material.dispersion, material.ior, material.thickness,
		material.attenuationColor, material.attenuationDistance );
	material.transmissionAlpha = mix( material.transmissionAlpha, transmitted.a, material.transmission );
	totalDiffuse = mix( totalDiffuse, transmitted.rgb, material.transmission );
#endif`,ym=`#ifdef USE_TRANSMISSION
	uniform float transmission;
	uniform float thickness;
	uniform float attenuationDistance;
	uniform vec3 attenuationColor;
	#ifdef USE_TRANSMISSIONMAP
		uniform sampler2D transmissionMap;
	#endif
	#ifdef USE_THICKNESSMAP
		uniform sampler2D thicknessMap;
	#endif
	uniform vec2 transmissionSamplerSize;
	uniform sampler2D transmissionSamplerMap;
	uniform mat4 modelMatrix;
	uniform mat4 projectionMatrix;
	varying vec3 vWorldPosition;
	float w0( float a ) {
		return ( 1.0 / 6.0 ) * ( a * ( a * ( - a + 3.0 ) - 3.0 ) + 1.0 );
	}
	float w1( float a ) {
		return ( 1.0 / 6.0 ) * ( a *  a * ( 3.0 * a - 6.0 ) + 4.0 );
	}
	float w2( float a ){
		return ( 1.0 / 6.0 ) * ( a * ( a * ( - 3.0 * a + 3.0 ) + 3.0 ) + 1.0 );
	}
	float w3( float a ) {
		return ( 1.0 / 6.0 ) * ( a * a * a );
	}
	float g0( float a ) {
		return w0( a ) + w1( a );
	}
	float g1( float a ) {
		return w2( a ) + w3( a );
	}
	float h0( float a ) {
		return - 1.0 + w1( a ) / ( w0( a ) + w1( a ) );
	}
	float h1( float a ) {
		return 1.0 + w3( a ) / ( w2( a ) + w3( a ) );
	}
	vec4 bicubic( sampler2D tex, vec2 uv, vec4 texelSize, float lod ) {
		uv = uv * texelSize.zw + 0.5;
		vec2 iuv = floor( uv );
		vec2 fuv = fract( uv );
		float g0x = g0( fuv.x );
		float g1x = g1( fuv.x );
		float h0x = h0( fuv.x );
		float h1x = h1( fuv.x );
		float h0y = h0( fuv.y );
		float h1y = h1( fuv.y );
		vec2 p0 = ( vec2( iuv.x + h0x, iuv.y + h0y ) - 0.5 ) * texelSize.xy;
		vec2 p1 = ( vec2( iuv.x + h1x, iuv.y + h0y ) - 0.5 ) * texelSize.xy;
		vec2 p2 = ( vec2( iuv.x + h0x, iuv.y + h1y ) - 0.5 ) * texelSize.xy;
		vec2 p3 = ( vec2( iuv.x + h1x, iuv.y + h1y ) - 0.5 ) * texelSize.xy;
		return g0( fuv.y ) * ( g0x * textureLod( tex, p0, lod ) + g1x * textureLod( tex, p1, lod ) ) +
			g1( fuv.y ) * ( g0x * textureLod( tex, p2, lod ) + g1x * textureLod( tex, p3, lod ) );
	}
	vec4 textureBicubic( sampler2D sampler, vec2 uv, float lod ) {
		vec2 fLodSize = vec2( textureSize( sampler, int( lod ) ) );
		vec2 cLodSize = vec2( textureSize( sampler, int( lod + 1.0 ) ) );
		vec2 fLodSizeInv = 1.0 / fLodSize;
		vec2 cLodSizeInv = 1.0 / cLodSize;
		vec4 fSample = bicubic( sampler, uv, vec4( fLodSizeInv, fLodSize ), floor( lod ) );
		vec4 cSample = bicubic( sampler, uv, vec4( cLodSizeInv, cLodSize ), ceil( lod ) );
		return mix( fSample, cSample, fract( lod ) );
	}
	vec3 getVolumeTransmissionRay( const in vec3 n, const in vec3 v, const in float thickness, const in float ior, const in mat4 modelMatrix ) {
		vec3 refractionVector = refract( - v, normalize( n ), 1.0 / ior );
		vec3 modelScale;
		modelScale.x = length( vec3( modelMatrix[ 0 ].xyz ) );
		modelScale.y = length( vec3( modelMatrix[ 1 ].xyz ) );
		modelScale.z = length( vec3( modelMatrix[ 2 ].xyz ) );
		return normalize( refractionVector ) * thickness * modelScale;
	}
	float applyIorToRoughness( const in float roughness, const in float ior ) {
		return roughness * clamp( ior * 2.0 - 2.0, 0.0, 1.0 );
	}
	vec4 getTransmissionSample( const in vec2 fragCoord, const in float roughness, const in float ior ) {
		float lod = log2( transmissionSamplerSize.x ) * applyIorToRoughness( roughness, ior );
		return textureBicubic( transmissionSamplerMap, fragCoord.xy, lod );
	}
	vec3 volumeAttenuation( const in float transmissionDistance, const in vec3 attenuationColor, const in float attenuationDistance ) {
		if ( isinf( attenuationDistance ) ) {
			return vec3( 1.0 );
		} else {
			vec3 attenuationCoefficient = -log( attenuationColor ) / attenuationDistance;
			vec3 transmittance = exp( - attenuationCoefficient * transmissionDistance );			return transmittance;
		}
	}
	vec4 getIBLVolumeRefraction( const in vec3 n, const in vec3 v, const in float roughness, const in vec3 diffuseColor,
		const in vec3 specularColor, const in float specularF90, const in vec3 position, const in mat4 modelMatrix,
		const in mat4 viewMatrix, const in mat4 projMatrix, const in float dispersion, const in float ior, const in float thickness,
		const in vec3 attenuationColor, const in float attenuationDistance ) {
		vec4 transmittedLight;
		vec3 transmittance;
		#ifdef USE_DISPERSION
			float halfSpread = ( ior - 1.0 ) * 0.025 * dispersion;
			vec3 iors = vec3( ior - halfSpread, ior, ior + halfSpread );
			for ( int i = 0; i < 3; i ++ ) {
				vec3 transmissionRay = getVolumeTransmissionRay( n, v, thickness, iors[ i ], modelMatrix );
				vec3 refractedRayExit = position + transmissionRay;
				vec4 ndcPos = projMatrix * viewMatrix * vec4( refractedRayExit, 1.0 );
				vec2 refractionCoords = ndcPos.xy / ndcPos.w;
				refractionCoords += 1.0;
				refractionCoords /= 2.0;
				vec4 transmissionSample = getTransmissionSample( refractionCoords, roughness, iors[ i ] );
				transmittedLight[ i ] = transmissionSample[ i ];
				transmittedLight.a += transmissionSample.a;
				transmittance[ i ] = diffuseColor[ i ] * volumeAttenuation( length( transmissionRay ), attenuationColor, attenuationDistance )[ i ];
			}
			transmittedLight.a /= 3.0;
		#else
			vec3 transmissionRay = getVolumeTransmissionRay( n, v, thickness, ior, modelMatrix );
			vec3 refractedRayExit = position + transmissionRay;
			vec4 ndcPos = projMatrix * viewMatrix * vec4( refractedRayExit, 1.0 );
			vec2 refractionCoords = ndcPos.xy / ndcPos.w;
			refractionCoords += 1.0;
			refractionCoords /= 2.0;
			transmittedLight = getTransmissionSample( refractionCoords, roughness, ior );
			transmittance = diffuseColor * volumeAttenuation( length( transmissionRay ), attenuationColor, attenuationDistance );
		#endif
		vec3 attenuatedColor = transmittance * transmittedLight.rgb;
		vec3 F = EnvironmentBRDF( n, v, specularColor, specularF90, roughness );
		float transmittanceFactor = ( transmittance.r + transmittance.g + transmittance.b ) / 3.0;
		return vec4( ( 1.0 - F ) * attenuatedColor, 1.0 - ( 1.0 - transmittedLight.a ) * transmittanceFactor );
	}
#endif`,_m=`#if defined( USE_UV ) || defined( USE_ANISOTROPY )
	varying vec2 vUv;
#endif
#ifdef USE_MAP
	varying vec2 vMapUv;
#endif
#ifdef USE_ALPHAMAP
	varying vec2 vAlphaMapUv;
#endif
#ifdef USE_LIGHTMAP
	varying vec2 vLightMapUv;
#endif
#ifdef USE_AOMAP
	varying vec2 vAoMapUv;
#endif
#ifdef USE_BUMPMAP
	varying vec2 vBumpMapUv;
#endif
#ifdef USE_NORMALMAP
	varying vec2 vNormalMapUv;
#endif
#ifdef USE_EMISSIVEMAP
	varying vec2 vEmissiveMapUv;
#endif
#ifdef USE_METALNESSMAP
	varying vec2 vMetalnessMapUv;
#endif
#ifdef USE_ROUGHNESSMAP
	varying vec2 vRoughnessMapUv;
#endif
#ifdef USE_ANISOTROPYMAP
	varying vec2 vAnisotropyMapUv;
#endif
#ifdef USE_CLEARCOATMAP
	varying vec2 vClearcoatMapUv;
#endif
#ifdef USE_CLEARCOAT_NORMALMAP
	varying vec2 vClearcoatNormalMapUv;
#endif
#ifdef USE_CLEARCOAT_ROUGHNESSMAP
	varying vec2 vClearcoatRoughnessMapUv;
#endif
#ifdef USE_IRIDESCENCEMAP
	varying vec2 vIridescenceMapUv;
#endif
#ifdef USE_IRIDESCENCE_THICKNESSMAP
	varying vec2 vIridescenceThicknessMapUv;
#endif
#ifdef USE_SHEEN_COLORMAP
	varying vec2 vSheenColorMapUv;
#endif
#ifdef USE_SHEEN_ROUGHNESSMAP
	varying vec2 vSheenRoughnessMapUv;
#endif
#ifdef USE_SPECULARMAP
	varying vec2 vSpecularMapUv;
#endif
#ifdef USE_SPECULAR_COLORMAP
	varying vec2 vSpecularColorMapUv;
#endif
#ifdef USE_SPECULAR_INTENSITYMAP
	varying vec2 vSpecularIntensityMapUv;
#endif
#ifdef USE_TRANSMISSIONMAP
	uniform mat3 transmissionMapTransform;
	varying vec2 vTransmissionMapUv;
#endif
#ifdef USE_THICKNESSMAP
	uniform mat3 thicknessMapTransform;
	varying vec2 vThicknessMapUv;
#endif`,vm=`#if defined( USE_UV ) || defined( USE_ANISOTROPY )
	varying vec2 vUv;
#endif
#ifdef USE_MAP
	uniform mat3 mapTransform;
	varying vec2 vMapUv;
#endif
#ifdef USE_ALPHAMAP
	uniform mat3 alphaMapTransform;
	varying vec2 vAlphaMapUv;
#endif
#ifdef USE_LIGHTMAP
	uniform mat3 lightMapTransform;
	varying vec2 vLightMapUv;
#endif
#ifdef USE_AOMAP
	uniform mat3 aoMapTransform;
	varying vec2 vAoMapUv;
#endif
#ifdef USE_BUMPMAP
	uniform mat3 bumpMapTransform;
	varying vec2 vBumpMapUv;
#endif
#ifdef USE_NORMALMAP
	uniform mat3 normalMapTransform;
	varying vec2 vNormalMapUv;
#endif
#ifdef USE_DISPLACEMENTMAP
	uniform mat3 displacementMapTransform;
	varying vec2 vDisplacementMapUv;
#endif
#ifdef USE_EMISSIVEMAP
	uniform mat3 emissiveMapTransform;
	varying vec2 vEmissiveMapUv;
#endif
#ifdef USE_METALNESSMAP
	uniform mat3 metalnessMapTransform;
	varying vec2 vMetalnessMapUv;
#endif
#ifdef USE_ROUGHNESSMAP
	uniform mat3 roughnessMapTransform;
	varying vec2 vRoughnessMapUv;
#endif
#ifdef USE_ANISOTROPYMAP
	uniform mat3 anisotropyMapTransform;
	varying vec2 vAnisotropyMapUv;
#endif
#ifdef USE_CLEARCOATMAP
	uniform mat3 clearcoatMapTransform;
	varying vec2 vClearcoatMapUv;
#endif
#ifdef USE_CLEARCOAT_NORMALMAP
	uniform mat3 clearcoatNormalMapTransform;
	varying vec2 vClearcoatNormalMapUv;
#endif
#ifdef USE_CLEARCOAT_ROUGHNESSMAP
	uniform mat3 clearcoatRoughnessMapTransform;
	varying vec2 vClearcoatRoughnessMapUv;
#endif
#ifdef USE_SHEEN_COLORMAP
	uniform mat3 sheenColorMapTransform;
	varying vec2 vSheenColorMapUv;
#endif
#ifdef USE_SHEEN_ROUGHNESSMAP
	uniform mat3 sheenRoughnessMapTransform;
	varying vec2 vSheenRoughnessMapUv;
#endif
#ifdef USE_IRIDESCENCEMAP
	uniform mat3 iridescenceMapTransform;
	varying vec2 vIridescenceMapUv;
#endif
#ifdef USE_IRIDESCENCE_THICKNESSMAP
	uniform mat3 iridescenceThicknessMapTransform;
	varying vec2 vIridescenceThicknessMapUv;
#endif
#ifdef USE_SPECULARMAP
	uniform mat3 specularMapTransform;
	varying vec2 vSpecularMapUv;
#endif
#ifdef USE_SPECULAR_COLORMAP
	uniform mat3 specularColorMapTransform;
	varying vec2 vSpecularColorMapUv;
#endif
#ifdef USE_SPECULAR_INTENSITYMAP
	uniform mat3 specularIntensityMapTransform;
	varying vec2 vSpecularIntensityMapUv;
#endif
#ifdef USE_TRANSMISSIONMAP
	uniform mat3 transmissionMapTransform;
	varying vec2 vTransmissionMapUv;
#endif
#ifdef USE_THICKNESSMAP
	uniform mat3 thicknessMapTransform;
	varying vec2 vThicknessMapUv;
#endif`,bm=`#if defined( USE_UV ) || defined( USE_ANISOTROPY )
	vUv = vec3( uv, 1 ).xy;
#endif
#ifdef USE_MAP
	vMapUv = ( mapTransform * vec3( MAP_UV, 1 ) ).xy;
#endif
#ifdef USE_ALPHAMAP
	vAlphaMapUv = ( alphaMapTransform * vec3( ALPHAMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_LIGHTMAP
	vLightMapUv = ( lightMapTransform * vec3( LIGHTMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_AOMAP
	vAoMapUv = ( aoMapTransform * vec3( AOMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_BUMPMAP
	vBumpMapUv = ( bumpMapTransform * vec3( BUMPMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_NORMALMAP
	vNormalMapUv = ( normalMapTransform * vec3( NORMALMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_DISPLACEMENTMAP
	vDisplacementMapUv = ( displacementMapTransform * vec3( DISPLACEMENTMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_EMISSIVEMAP
	vEmissiveMapUv = ( emissiveMapTransform * vec3( EMISSIVEMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_METALNESSMAP
	vMetalnessMapUv = ( metalnessMapTransform * vec3( METALNESSMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_ROUGHNESSMAP
	vRoughnessMapUv = ( roughnessMapTransform * vec3( ROUGHNESSMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_ANISOTROPYMAP
	vAnisotropyMapUv = ( anisotropyMapTransform * vec3( ANISOTROPYMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_CLEARCOATMAP
	vClearcoatMapUv = ( clearcoatMapTransform * vec3( CLEARCOATMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_CLEARCOAT_NORMALMAP
	vClearcoatNormalMapUv = ( clearcoatNormalMapTransform * vec3( CLEARCOAT_NORMALMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_CLEARCOAT_ROUGHNESSMAP
	vClearcoatRoughnessMapUv = ( clearcoatRoughnessMapTransform * vec3( CLEARCOAT_ROUGHNESSMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_IRIDESCENCEMAP
	vIridescenceMapUv = ( iridescenceMapTransform * vec3( IRIDESCENCEMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_IRIDESCENCE_THICKNESSMAP
	vIridescenceThicknessMapUv = ( iridescenceThicknessMapTransform * vec3( IRIDESCENCE_THICKNESSMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_SHEEN_COLORMAP
	vSheenColorMapUv = ( sheenColorMapTransform * vec3( SHEEN_COLORMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_SHEEN_ROUGHNESSMAP
	vSheenRoughnessMapUv = ( sheenRoughnessMapTransform * vec3( SHEEN_ROUGHNESSMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_SPECULARMAP
	vSpecularMapUv = ( specularMapTransform * vec3( SPECULARMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_SPECULAR_COLORMAP
	vSpecularColorMapUv = ( specularColorMapTransform * vec3( SPECULAR_COLORMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_SPECULAR_INTENSITYMAP
	vSpecularIntensityMapUv = ( specularIntensityMapTransform * vec3( SPECULAR_INTENSITYMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_TRANSMISSIONMAP
	vTransmissionMapUv = ( transmissionMapTransform * vec3( TRANSMISSIONMAP_UV, 1 ) ).xy;
#endif
#ifdef USE_THICKNESSMAP
	vThicknessMapUv = ( thicknessMapTransform * vec3( THICKNESSMAP_UV, 1 ) ).xy;
#endif`,Mm=`#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
	vec4 worldPosition = vec4( transformed, 1.0 );
	#ifdef USE_BATCHING
		worldPosition = batchingMatrix * worldPosition;
	#endif
	#ifdef USE_INSTANCING
		worldPosition = instanceMatrix * worldPosition;
	#endif
	worldPosition = modelMatrix * worldPosition;
#endif`,Sm=`varying vec2 vUv;
uniform mat3 uvTransform;
void main() {
	vUv = ( uvTransform * vec3( uv, 1 ) ).xy;
	gl_Position = vec4( position.xy, 1.0, 1.0 );
}`,wm=`uniform sampler2D t2D;
uniform float backgroundIntensity;
varying vec2 vUv;
void main() {
	vec4 texColor = texture2D( t2D, vUv );
	#ifdef DECODE_VIDEO_TEXTURE
		texColor = vec4( mix( pow( texColor.rgb * 0.9478672986 + vec3( 0.0521327014 ), vec3( 2.4 ) ), texColor.rgb * 0.0773993808, vec3( lessThanEqual( texColor.rgb, vec3( 0.04045 ) ) ) ), texColor.w );
	#endif
	texColor.rgb *= backgroundIntensity;
	gl_FragColor = texColor;
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,Em=`varying vec3 vWorldDirection;
#include <common>
void main() {
	vWorldDirection = transformDirection( position, modelMatrix );
	#include <begin_vertex>
	#include <project_vertex>
	gl_Position.z = gl_Position.w;
}`,Tm=`#ifdef ENVMAP_TYPE_CUBE
	uniform samplerCube envMap;
#elif defined( ENVMAP_TYPE_CUBE_UV )
	uniform sampler2D envMap;
#endif
uniform float backgroundBlurriness;
uniform float backgroundIntensity;
uniform mat3 backgroundRotation;
varying vec3 vWorldDirection;
#include <cube_uv_reflection_fragment>
void main() {
	#ifdef ENVMAP_TYPE_CUBE
		vec4 texColor = textureCube( envMap, backgroundRotation * vWorldDirection );
	#elif defined( ENVMAP_TYPE_CUBE_UV )
		vec4 texColor = textureCubeUV( envMap, backgroundRotation * vWorldDirection, backgroundBlurriness );
	#else
		vec4 texColor = vec4( 0.0, 0.0, 0.0, 1.0 );
	#endif
	texColor.rgb *= backgroundIntensity;
	gl_FragColor = texColor;
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,Am=`varying vec3 vWorldDirection;
#include <common>
void main() {
	vWorldDirection = transformDirection( position, modelMatrix );
	#include <begin_vertex>
	#include <project_vertex>
	gl_Position.z = gl_Position.w;
}`,Rm=`uniform samplerCube tCube;
uniform float tFlip;
uniform float opacity;
varying vec3 vWorldDirection;
void main() {
	vec4 texColor = textureCube( tCube, vec3( tFlip * vWorldDirection.x, vWorldDirection.yz ) );
	gl_FragColor = texColor;
	gl_FragColor.a *= opacity;
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,Cm=`#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <displacementmap_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
varying vec2 vHighPrecisionZW;
void main() {
	#include <uv_vertex>
	#include <batching_vertex>
	#include <skinbase_vertex>
	#include <morphinstance_vertex>
	#ifdef USE_DISPLACEMENTMAP
		#include <beginnormal_vertex>
		#include <morphnormal_vertex>
		#include <skinnormal_vertex>
	#endif
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <displacementmap_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	vHighPrecisionZW = gl_Position.zw;
}`,Im=`#if DEPTH_PACKING == 3200
	uniform float opacity;
#endif
#include <common>
#include <packing>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
varying vec2 vHighPrecisionZW;
void main() {
	vec4 diffuseColor = vec4( 1.0 );
	#include <clipping_planes_fragment>
	#if DEPTH_PACKING == 3200
		diffuseColor.a = opacity;
	#endif
	#include <map_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	#include <logdepthbuf_fragment>
	#ifdef USE_REVERSED_DEPTH_BUFFER
		float fragCoordZ = vHighPrecisionZW[ 0 ] / vHighPrecisionZW[ 1 ];
	#else
		float fragCoordZ = 0.5 * vHighPrecisionZW[ 0 ] / vHighPrecisionZW[ 1 ] + 0.5;
	#endif
	#if DEPTH_PACKING == 3200
		gl_FragColor = vec4( vec3( 1.0 - fragCoordZ ), opacity );
	#elif DEPTH_PACKING == 3201
		gl_FragColor = packDepthToRGBA( fragCoordZ );
	#elif DEPTH_PACKING == 3202
		gl_FragColor = vec4( packDepthToRGB( fragCoordZ ), 1.0 );
	#elif DEPTH_PACKING == 3203
		gl_FragColor = vec4( packDepthToRG( fragCoordZ ), 0.0, 1.0 );
	#endif
}`,Pm=`#define DISTANCE
varying vec3 vWorldPosition;
#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <displacementmap_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	#include <batching_vertex>
	#include <skinbase_vertex>
	#include <morphinstance_vertex>
	#ifdef USE_DISPLACEMENTMAP
		#include <beginnormal_vertex>
		#include <morphnormal_vertex>
		#include <skinnormal_vertex>
	#endif
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <displacementmap_vertex>
	#include <project_vertex>
	#include <worldpos_vertex>
	#include <clipping_planes_vertex>
	vWorldPosition = worldPosition.xyz;
}`,Lm=`#define DISTANCE
uniform vec3 referencePosition;
uniform float nearDistance;
uniform float farDistance;
varying vec3 vWorldPosition;
#include <common>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( 1.0 );
	#include <clipping_planes_fragment>
	#include <map_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	float dist = length( vWorldPosition - referencePosition );
	dist = ( dist - nearDistance ) / ( farDistance - nearDistance );
	dist = saturate( dist );
	gl_FragColor = vec4( dist, 0.0, 0.0, 1.0 );
}`,Dm=`varying vec3 vWorldDirection;
#include <common>
void main() {
	vWorldDirection = transformDirection( position, modelMatrix );
	#include <begin_vertex>
	#include <project_vertex>
}`,Um=`uniform sampler2D tEquirect;
varying vec3 vWorldDirection;
#include <common>
void main() {
	vec3 direction = normalize( vWorldDirection );
	vec2 sampleUV = equirectUv( direction );
	gl_FragColor = texture2D( tEquirect, sampleUV );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,Nm=`uniform float scale;
attribute float lineDistance;
varying float vLineDistance;
#include <common>
#include <uv_pars_vertex>
#include <color_pars_vertex>
#include <fog_pars_vertex>
#include <morphtarget_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	vLineDistance = scale * lineDistance;
	#include <uv_vertex>
	#include <color_vertex>
	#include <morphinstance_vertex>
	#include <morphcolor_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	#include <fog_vertex>
}`,Fm=`uniform vec3 diffuse;
uniform float opacity;
uniform float dashSize;
uniform float totalSize;
varying float vLineDistance;
#include <common>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	if ( mod( vLineDistance, totalSize ) > dashSize ) {
		discard;
	}
	vec3 outgoingLight = vec3( 0.0 );
	#include <logdepthbuf_fragment>
	#include <map_fragment>
	#include <color_fragment>
	outgoingLight = diffuseColor.rgb;
	#include <opaque_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
}`,Bm=`#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <envmap_pars_vertex>
#include <color_pars_vertex>
#include <fog_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	#include <color_vertex>
	#include <morphinstance_vertex>
	#include <morphcolor_vertex>
	#include <batching_vertex>
	#if defined ( USE_ENVMAP ) || defined ( USE_SKINNING )
		#include <beginnormal_vertex>
		#include <morphnormal_vertex>
		#include <skinbase_vertex>
		#include <skinnormal_vertex>
		#include <defaultnormal_vertex>
	#endif
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	#include <worldpos_vertex>
	#include <envmap_vertex>
	#include <fog_vertex>
}`,Om=`uniform vec3 diffuse;
uniform float opacity;
#ifndef FLAT_SHADED
	varying vec3 vNormal;
#endif
#include <common>
#include <dithering_pars_fragment>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <aomap_pars_fragment>
#include <lightmap_pars_fragment>
#include <envmap_common_pars_fragment>
#include <envmap_pars_fragment>
#include <fog_pars_fragment>
#include <specularmap_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	#include <logdepthbuf_fragment>
	#include <map_fragment>
	#include <color_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	#include <specularmap_fragment>
	ReflectedLight reflectedLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
	#ifdef USE_LIGHTMAP
		vec4 lightMapTexel = texture2D( lightMap, vLightMapUv );
		reflectedLight.indirectDiffuse += lightMapTexel.rgb * lightMapIntensity * RECIPROCAL_PI;
	#else
		reflectedLight.indirectDiffuse += vec3( 1.0 );
	#endif
	#include <aomap_fragment>
	reflectedLight.indirectDiffuse *= diffuseColor.rgb;
	vec3 outgoingLight = reflectedLight.indirectDiffuse;
	#include <envmap_fragment>
	#include <opaque_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
	#include <dithering_fragment>
}`,zm=`#define LAMBERT
varying vec3 vViewPosition;
#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <displacementmap_pars_vertex>
#include <envmap_pars_vertex>
#include <color_pars_vertex>
#include <fog_pars_vertex>
#include <normal_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <shadowmap_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	#include <color_vertex>
	#include <morphinstance_vertex>
	#include <morphcolor_vertex>
	#include <batching_vertex>
	#include <beginnormal_vertex>
	#include <morphnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <defaultnormal_vertex>
	#include <normal_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <displacementmap_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	vViewPosition = - mvPosition.xyz;
	#include <worldpos_vertex>
	#include <envmap_vertex>
	#include <shadowmap_vertex>
	#include <fog_vertex>
}`,km=`#define LAMBERT
uniform vec3 diffuse;
uniform vec3 emissive;
uniform float opacity;
#include <common>
#include <dithering_pars_fragment>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <aomap_pars_fragment>
#include <lightmap_pars_fragment>
#include <emissivemap_pars_fragment>
#include <cube_uv_reflection_fragment>
#include <envmap_common_pars_fragment>
#include <envmap_pars_fragment>
#include <envmap_physical_pars_fragment>
#include <fog_pars_fragment>
#include <bsdfs>
#include <lights_pars_begin>
#include <normal_pars_fragment>
#include <lights_lambert_pars_fragment>
#include <shadowmap_pars_fragment>
#include <bumpmap_pars_fragment>
#include <normalmap_pars_fragment>
#include <specularmap_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	ReflectedLight reflectedLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
	vec3 totalEmissiveRadiance = emissive;
	#include <logdepthbuf_fragment>
	#include <map_fragment>
	#include <color_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	#include <specularmap_fragment>
	#include <normal_fragment_begin>
	#include <normal_fragment_maps>
	#include <emissivemap_fragment>
	#include <lights_lambert_fragment>
	#include <lights_fragment_begin>
	#include <lights_fragment_maps>
	#include <lights_fragment_end>
	#include <aomap_fragment>
	vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;
	#include <envmap_fragment>
	#include <opaque_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
	#include <dithering_fragment>
}`,Hm=`#define MATCAP
varying vec3 vViewPosition;
#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <color_pars_vertex>
#include <displacementmap_pars_vertex>
#include <fog_pars_vertex>
#include <normal_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	#include <color_vertex>
	#include <morphinstance_vertex>
	#include <morphcolor_vertex>
	#include <batching_vertex>
	#include <beginnormal_vertex>
	#include <morphnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <defaultnormal_vertex>
	#include <normal_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <displacementmap_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	#include <fog_vertex>
	vViewPosition = - mvPosition.xyz;
}`,Vm=`#define MATCAP
uniform vec3 diffuse;
uniform float opacity;
uniform sampler2D matcap;
varying vec3 vViewPosition;
#include <common>
#include <dithering_pars_fragment>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <fog_pars_fragment>
#include <normal_pars_fragment>
#include <bumpmap_pars_fragment>
#include <normalmap_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	#include <logdepthbuf_fragment>
	#include <map_fragment>
	#include <color_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	#include <normal_fragment_begin>
	#include <normal_fragment_maps>
	vec3 viewDir = normalize( vViewPosition );
	vec3 x = normalize( vec3( viewDir.z, 0.0, - viewDir.x ) );
	vec3 y = cross( viewDir, x );
	vec2 uv = vec2( dot( x, normal ), dot( y, normal ) ) * 0.495 + 0.5;
	#ifdef USE_MATCAP
		vec4 matcapColor = texture2D( matcap, uv );
	#else
		vec4 matcapColor = vec4( vec3( mix( 0.2, 0.8, uv.y ) ), 1.0 );
	#endif
	vec3 outgoingLight = diffuseColor.rgb * matcapColor.rgb;
	#include <opaque_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
	#include <dithering_fragment>
}`,Gm=`#define NORMAL
#if defined( FLAT_SHADED ) || defined( USE_BUMPMAP ) || defined( USE_NORMALMAP_TANGENTSPACE )
	varying vec3 vViewPosition;
#endif
#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <displacementmap_pars_vertex>
#include <normal_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	#include <batching_vertex>
	#include <beginnormal_vertex>
	#include <morphinstance_vertex>
	#include <morphnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <defaultnormal_vertex>
	#include <normal_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <displacementmap_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
#if defined( FLAT_SHADED ) || defined( USE_BUMPMAP ) || defined( USE_NORMALMAP_TANGENTSPACE )
	vViewPosition = - mvPosition.xyz;
#endif
}`,Wm=`#define NORMAL
uniform float opacity;
#if defined( FLAT_SHADED ) || defined( USE_BUMPMAP ) || defined( USE_NORMALMAP_TANGENTSPACE )
	varying vec3 vViewPosition;
#endif
#include <uv_pars_fragment>
#include <normal_pars_fragment>
#include <bumpmap_pars_fragment>
#include <normalmap_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( 0.0, 0.0, 0.0, opacity );
	#include <clipping_planes_fragment>
	#include <logdepthbuf_fragment>
	#include <normal_fragment_begin>
	#include <normal_fragment_maps>
	gl_FragColor = vec4( normalize( normal ) * 0.5 + 0.5, diffuseColor.a );
	#ifdef OPAQUE
		gl_FragColor.a = 1.0;
	#endif
}`,Xm=`#define PHONG
varying vec3 vViewPosition;
#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <displacementmap_pars_vertex>
#include <envmap_pars_vertex>
#include <color_pars_vertex>
#include <fog_pars_vertex>
#include <normal_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <shadowmap_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	#include <color_vertex>
	#include <morphcolor_vertex>
	#include <batching_vertex>
	#include <beginnormal_vertex>
	#include <morphinstance_vertex>
	#include <morphnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <defaultnormal_vertex>
	#include <normal_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <displacementmap_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	vViewPosition = - mvPosition.xyz;
	#include <worldpos_vertex>
	#include <envmap_vertex>
	#include <shadowmap_vertex>
	#include <fog_vertex>
}`,qm=`#define PHONG
uniform vec3 diffuse;
uniform vec3 emissive;
uniform vec3 specular;
uniform float shininess;
uniform float opacity;
#include <common>
#include <dithering_pars_fragment>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <aomap_pars_fragment>
#include <lightmap_pars_fragment>
#include <emissivemap_pars_fragment>
#include <cube_uv_reflection_fragment>
#include <envmap_common_pars_fragment>
#include <envmap_pars_fragment>
#include <envmap_physical_pars_fragment>
#include <fog_pars_fragment>
#include <bsdfs>
#include <lights_pars_begin>
#include <normal_pars_fragment>
#include <lights_phong_pars_fragment>
#include <shadowmap_pars_fragment>
#include <bumpmap_pars_fragment>
#include <normalmap_pars_fragment>
#include <specularmap_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	ReflectedLight reflectedLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
	vec3 totalEmissiveRadiance = emissive;
	#include <logdepthbuf_fragment>
	#include <map_fragment>
	#include <color_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	#include <specularmap_fragment>
	#include <normal_fragment_begin>
	#include <normal_fragment_maps>
	#include <emissivemap_fragment>
	#include <lights_phong_fragment>
	#include <lights_fragment_begin>
	#include <lights_fragment_maps>
	#include <lights_fragment_end>
	#include <aomap_fragment>
	vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + reflectedLight.directSpecular + reflectedLight.indirectSpecular + totalEmissiveRadiance;
	#include <envmap_fragment>
	#include <opaque_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
	#include <dithering_fragment>
}`,Ym=`#define STANDARD
varying vec3 vViewPosition;
#ifdef USE_TRANSMISSION
	varying vec3 vWorldPosition;
#endif
#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <displacementmap_pars_vertex>
#include <color_pars_vertex>
#include <fog_pars_vertex>
#include <normal_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <shadowmap_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	#include <color_vertex>
	#include <morphinstance_vertex>
	#include <morphcolor_vertex>
	#include <batching_vertex>
	#include <beginnormal_vertex>
	#include <morphnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <defaultnormal_vertex>
	#include <normal_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <displacementmap_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	vViewPosition = - mvPosition.xyz;
	#include <worldpos_vertex>
	#include <shadowmap_vertex>
	#include <fog_vertex>
#ifdef USE_TRANSMISSION
	vWorldPosition = worldPosition.xyz;
#endif
}`,$m=`#define STANDARD
#ifdef PHYSICAL
	#define IOR
	#define USE_SPECULAR
#endif
uniform vec3 diffuse;
uniform vec3 emissive;
uniform float roughness;
uniform float metalness;
uniform float opacity;
#ifdef IOR
	uniform float ior;
#endif
#ifdef USE_SPECULAR
	uniform float specularIntensity;
	uniform vec3 specularColor;
	#ifdef USE_SPECULAR_COLORMAP
		uniform sampler2D specularColorMap;
	#endif
	#ifdef USE_SPECULAR_INTENSITYMAP
		uniform sampler2D specularIntensityMap;
	#endif
#endif
#ifdef USE_CLEARCOAT
	uniform float clearcoat;
	uniform float clearcoatRoughness;
#endif
#ifdef USE_DISPERSION
	uniform float dispersion;
#endif
#ifdef USE_RETROREFLECTION
	uniform float retroreflectivity;
#endif
#ifdef USE_IRIDESCENCE
	uniform float iridescence;
	uniform float iridescenceIOR;
	uniform float iridescenceThicknessMinimum;
	uniform float iridescenceThicknessMaximum;
#endif
#ifdef USE_SHEEN
	uniform vec3 sheenColor;
	uniform float sheenRoughness;
	#ifdef USE_SHEEN_COLORMAP
		uniform sampler2D sheenColorMap;
	#endif
	#ifdef USE_SHEEN_ROUGHNESSMAP
		uniform sampler2D sheenRoughnessMap;
	#endif
#endif
#ifdef USE_ANISOTROPY
	uniform vec2 anisotropyVector;
	#ifdef USE_ANISOTROPYMAP
		uniform sampler2D anisotropyMap;
	#endif
#endif
varying vec3 vViewPosition;
#include <common>
#include <dithering_pars_fragment>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <aomap_pars_fragment>
#include <lightmap_pars_fragment>
#include <emissivemap_pars_fragment>
#include <iridescence_fragment>
#include <cube_uv_reflection_fragment>
#include <envmap_common_pars_fragment>
#include <envmap_physical_pars_fragment>
#include <fog_pars_fragment>
#include <lights_pars_begin>
#include <normal_pars_fragment>
#include <lights_physical_pars_fragment>
#include <transmission_pars_fragment>
#include <shadowmap_pars_fragment>
#include <bumpmap_pars_fragment>
#include <normalmap_pars_fragment>
#include <clearcoat_pars_fragment>
#include <iridescence_pars_fragment>
#include <roughnessmap_pars_fragment>
#include <metalnessmap_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	ReflectedLight reflectedLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
	vec3 totalEmissiveRadiance = emissive;
	#include <logdepthbuf_fragment>
	#include <map_fragment>
	#include <color_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	#include <roughnessmap_fragment>
	#include <metalnessmap_fragment>
	#include <normal_fragment_begin>
	#include <normal_fragment_maps>
	#include <clearcoat_normal_fragment_begin>
	#include <clearcoat_normal_fragment_maps>
	#include <emissivemap_fragment>
	#include <lights_physical_fragment>
	#include <lights_fragment_begin>
	#include <lights_fragment_maps>
	#include <lights_fragment_end>
	#include <aomap_fragment>
	vec3 totalDiffuse = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
	vec3 totalSpecular = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
	#include <transmission_fragment>
	vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;
	#ifdef USE_SHEEN
 
		outgoingLight = outgoingLight + sheenSpecularDirect + sheenSpecularIndirect;
 
 	#endif
	#ifdef USE_CLEARCOAT
		float dotNVcc = saturate( dot( geometryClearcoatNormal, geometryViewDir ) );
		vec3 Fcc = F_Schlick( material.clearcoatF0, material.clearcoatF90, dotNVcc );
		outgoingLight = outgoingLight * ( 1.0 - material.clearcoat * Fcc ) + ( clearcoatSpecularDirect + clearcoatSpecularIndirect ) * material.clearcoat;
	#endif
	#include <opaque_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
	#include <dithering_fragment>
}`,Zm=`#define TOON
varying vec3 vViewPosition;
#include <common>
#include <batching_pars_vertex>
#include <uv_pars_vertex>
#include <displacementmap_pars_vertex>
#include <color_pars_vertex>
#include <fog_pars_vertex>
#include <normal_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <shadowmap_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	#include <color_vertex>
	#include <morphinstance_vertex>
	#include <morphcolor_vertex>
	#include <batching_vertex>
	#include <beginnormal_vertex>
	#include <morphnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <defaultnormal_vertex>
	#include <normal_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <displacementmap_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	vViewPosition = - mvPosition.xyz;
	#include <worldpos_vertex>
	#include <shadowmap_vertex>
	#include <fog_vertex>
}`,Jm=`#define TOON
uniform vec3 diffuse;
uniform vec3 emissive;
uniform float opacity;
#include <common>
#include <dithering_pars_fragment>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <aomap_pars_fragment>
#include <lightmap_pars_fragment>
#include <emissivemap_pars_fragment>
#include <gradientmap_pars_fragment>
#include <fog_pars_fragment>
#include <bsdfs>
#include <lights_pars_begin>
#include <normal_pars_fragment>
#include <lights_toon_pars_fragment>
#include <shadowmap_pars_fragment>
#include <bumpmap_pars_fragment>
#include <normalmap_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	ReflectedLight reflectedLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );
	vec3 totalEmissiveRadiance = emissive;
	#include <logdepthbuf_fragment>
	#include <map_fragment>
	#include <color_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	#include <normal_fragment_begin>
	#include <normal_fragment_maps>
	#include <emissivemap_fragment>
	#include <lights_toon_fragment>
	#include <lights_fragment_begin>
	#include <lights_fragment_maps>
	#include <lights_fragment_end>
	#include <aomap_fragment>
	vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;
	#include <opaque_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
	#include <dithering_fragment>
}`,Km=`uniform float size;
uniform float scale;
#include <common>
#include <color_pars_vertex>
#include <fog_pars_vertex>
#include <morphtarget_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
#ifdef USE_POINTS_UV
	varying vec2 vUv;
	uniform mat3 uvTransform;
#endif
void main() {
	#ifdef USE_POINTS_UV
		vUv = ( uvTransform * vec3( uv, 1 ) ).xy;
	#endif
	#include <color_vertex>
	#include <morphinstance_vertex>
	#include <morphcolor_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <project_vertex>
	gl_PointSize = size;
	#ifdef USE_SIZEATTENUATION
		bool isPerspective = isPerspectiveMatrix( projectionMatrix );
		if ( isPerspective ) gl_PointSize *= ( scale / - mvPosition.z );
	#endif
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	#include <worldpos_vertex>
	#include <fog_vertex>
}`,jm=`uniform vec3 diffuse;
uniform float opacity;
#include <common>
#include <color_pars_fragment>
#include <map_particle_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	vec3 outgoingLight = vec3( 0.0 );
	#include <logdepthbuf_fragment>
	#include <map_particle_fragment>
	#include <color_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	outgoingLight = diffuseColor.rgb;
	#include <opaque_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
}`,Qm=`#include <common>
#include <batching_pars_vertex>
#include <fog_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <shadowmap_pars_vertex>
void main() {
	#include <batching_vertex>
	#include <beginnormal_vertex>
	#include <morphinstance_vertex>
	#include <morphnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <defaultnormal_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
	#include <project_vertex>
	#include <logdepthbuf_vertex>
	#include <worldpos_vertex>
	#include <shadowmap_vertex>
	#include <fog_vertex>
}`,tg=`uniform vec3 color;
uniform float opacity;
#include <common>
#include <fog_pars_fragment>
#include <bsdfs>
#include <lights_pars_begin>
#include <logdepthbuf_pars_fragment>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
void main() {
	#include <logdepthbuf_fragment>
	gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
	#include <premultiplied_alpha_fragment>
}`,eg=`uniform float rotation;
uniform vec2 center;
#include <common>
#include <uv_pars_vertex>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
void main() {
	#include <uv_vertex>
	vec4 mvPosition = modelViewMatrix[ 3 ];
	vec2 scale = vec2( length( modelMatrix[ 0 ].xyz ), length( modelMatrix[ 1 ].xyz ) );
	#ifndef USE_SIZEATTENUATION
		bool isPerspective = isPerspectiveMatrix( projectionMatrix );
		if ( isPerspective ) scale *= - mvPosition.z;
	#endif
	vec2 alignedPosition = ( position.xy - ( center - vec2( 0.5 ) ) ) * scale;
	vec2 rotatedPosition;
	rotatedPosition.x = cos( rotation ) * alignedPosition.x - sin( rotation ) * alignedPosition.y;
	rotatedPosition.y = sin( rotation ) * alignedPosition.x + cos( rotation ) * alignedPosition.y;
	mvPosition.xy += rotatedPosition;
	gl_Position = projectionMatrix * mvPosition;
	#include <logdepthbuf_vertex>
	#include <clipping_planes_vertex>
	#include <fog_vertex>
}`,ng=`uniform vec3 diffuse;
uniform float opacity;
#include <common>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphamap_pars_fragment>
#include <alphatest_pars_fragment>
#include <alphahash_pars_fragment>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
void main() {
	vec4 diffuseColor = vec4( diffuse, opacity );
	#include <clipping_planes_fragment>
	vec3 outgoingLight = vec3( 0.0 );
	#include <logdepthbuf_fragment>
	#include <map_fragment>
	#include <alphamap_fragment>
	#include <alphatest_fragment>
	#include <alphahash_fragment>
	outgoingLight = diffuseColor.rgb;
	#include <opaque_fragment>
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
	#include <fog_fragment>
}`,Qt={alphahash_fragment:Sp,alphahash_pars_fragment:wp,alphamap_fragment:Ep,alphamap_pars_fragment:Tp,alphatest_fragment:Ap,alphatest_pars_fragment:Rp,aomap_fragment:Cp,aomap_pars_fragment:Ip,batching_pars_vertex:Pp,batching_vertex:Lp,begin_vertex:Dp,beginnormal_vertex:Up,bsdfs:Np,iridescence_fragment:Fp,bumpmap_pars_fragment:Bp,clipping_planes_fragment:Op,clipping_planes_pars_fragment:zp,clipping_planes_pars_vertex:kp,clipping_planes_vertex:Hp,color_fragment:Vp,color_pars_fragment:Gp,color_pars_vertex:Wp,color_vertex:Xp,common:qp,cube_uv_reflection_fragment:Yp,defaultnormal_vertex:$p,displacementmap_pars_vertex:Zp,displacementmap_vertex:Jp,emissivemap_fragment:Kp,emissivemap_pars_fragment:jp,colorspace_fragment:Qp,colorspace_pars_fragment:t1,envmap_fragment:e1,envmap_common_pars_fragment:n1,envmap_pars_fragment:i1,envmap_pars_vertex:s1,envmap_physical_pars_fragment:m1,envmap_vertex:r1,fog_vertex:o1,fog_pars_vertex:a1,fog_fragment:l1,fog_pars_fragment:c1,gradientmap_pars_fragment:u1,lightmap_pars_fragment:h1,lights_lambert_fragment:d1,lights_lambert_pars_fragment:f1,lights_pars_begin:p1,lights_toon_fragment:g1,lights_toon_pars_fragment:x1,lights_phong_fragment:y1,lights_phong_pars_fragment:_1,lights_physical_fragment:v1,lights_physical_pars_fragment:b1,lights_fragment_begin:M1,lights_fragment_maps:S1,lights_fragment_end:w1,lightprobes_pars_fragment:E1,logdepthbuf_fragment:T1,logdepthbuf_pars_fragment:A1,logdepthbuf_pars_vertex:R1,logdepthbuf_vertex:C1,map_fragment:I1,map_pars_fragment:P1,map_particle_fragment:L1,map_particle_pars_fragment:D1,metalnessmap_fragment:U1,metalnessmap_pars_fragment:N1,morphinstance_vertex:F1,morphcolor_vertex:B1,morphnormal_vertex:O1,morphtarget_pars_vertex:z1,morphtarget_vertex:k1,normal_fragment_begin:H1,normal_fragment_maps:V1,normal_pars_fragment:G1,normal_pars_vertex:W1,normal_vertex:X1,normalmap_pars_fragment:q1,clearcoat_normal_fragment_begin:Y1,clearcoat_normal_fragment_maps:$1,clearcoat_pars_fragment:Z1,iridescence_pars_fragment:J1,opaque_fragment:K1,packing:j1,premultiplied_alpha_fragment:Q1,project_vertex:tm,dithering_fragment:em,dithering_pars_fragment:nm,roughnessmap_fragment:im,roughnessmap_pars_fragment:sm,shadowmap_pars_fragment:rm,shadowmap_pars_vertex:om,shadowmap_vertex:am,shadowmask_pars_fragment:lm,skinbase_vertex:cm,skinning_pars_vertex:um,skinning_vertex:hm,skinnormal_vertex:dm,specularmap_fragment:fm,specularmap_pars_fragment:pm,tonemapping_fragment:mm,tonemapping_pars_fragment:gm,transmission_fragment:xm,transmission_pars_fragment:ym,uv_pars_fragment:_m,uv_pars_vertex:vm,uv_vertex:bm,worldpos_vertex:Mm,background_vert:Sm,background_frag:wm,backgroundCube_vert:Em,backgroundCube_frag:Tm,cube_vert:Am,cube_frag:Rm,depth_vert:Cm,depth_frag:Im,distance_vert:Pm,distance_frag:Lm,equirect_vert:Dm,equirect_frag:Um,linedashed_vert:Nm,linedashed_frag:Fm,meshbasic_vert:Bm,meshbasic_frag:Om,meshlambert_vert:zm,meshlambert_frag:km,meshmatcap_vert:Hm,meshmatcap_frag:Vm,meshnormal_vert:Gm,meshnormal_frag:Wm,meshphong_vert:Xm,meshphong_frag:qm,meshphysical_vert:Ym,meshphysical_frag:$m,meshtoon_vert:Zm,meshtoon_frag:Jm,points_vert:Km,points_frag:jm,shadow_vert:Qm,shadow_frag:tg,sprite_vert:eg,sprite_frag:ng},wt={common:{diffuse:{value:new Xt(16777215)},opacity:{value:1},map:{value:null},mapTransform:{value:new Kt},alphaMap:{value:null},alphaMapTransform:{value:new Kt},alphaTest:{value:0}},specularmap:{specularMap:{value:null},specularMapTransform:{value:new Kt}},envmap:{envMap:{value:null},envMapRotation:{value:new Kt},reflectivity:{value:1},ior:{value:1.5},refractionRatio:{value:.98},dfgLUT:{value:null}},aomap:{aoMap:{value:null},aoMapIntensity:{value:1},aoMapTransform:{value:new Kt}},lightmap:{lightMap:{value:null},lightMapIntensity:{value:1},lightMapTransform:{value:new Kt}},bumpmap:{bumpMap:{value:null},bumpMapTransform:{value:new Kt},bumpScale:{value:1}},normalmap:{normalMap:{value:null},normalMapTransform:{value:new Kt},normalScale:{value:new at(1,1)}},displacementmap:{displacementMap:{value:null},displacementMapTransform:{value:new Kt},displacementScale:{value:1},displacementBias:{value:0}},emissivemap:{emissiveMap:{value:null},emissiveMapTransform:{value:new Kt}},metalnessmap:{metalnessMap:{value:null},metalnessMapTransform:{value:new Kt}},roughnessmap:{roughnessMap:{value:null},roughnessMapTransform:{value:new Kt}},gradientmap:{gradientMap:{value:null}},fog:{fogDensity:{value:25e-5},fogNear:{value:1},fogFar:{value:2e3},fogColor:{value:new Xt(16777215)}},lights:{ambientLightColor:{value:[]},lightProbe:{value:[]},sunLights:{value:[],properties:{direction:{},color:{}}},sunLightShadows:{value:[],properties:{shadowIntensity:1,shadowBias:{},shadowNormalBias:{},shadowRadius:{},shadowMapSize:{}}},sunShadowMatrix:{value:[]},sunShadowCascade:{value:[]},directionalLights:{value:[],properties:{direction:{},color:{}}},directionalLightShadows:{value:[],properties:{shadowIntensity:1,shadowBias:{},shadowNormalBias:{},shadowRadius:{},shadowMapSize:{}}},directionalShadowMatrix:{value:[]},spotLights:{value:[],properties:{color:{},position:{},direction:{},distance:{},coneCos:{},penumbraCos:{},decay:{}}},spotLightShadows:{value:[],properties:{shadowIntensity:1,shadowBias:{},shadowNormalBias:{},shadowRadius:{},shadowMapSize:{}}},spotLightMap:{value:[]},spotLightMatrix:{value:[]},pointLights:{value:[],properties:{color:{},position:{},decay:{},distance:{}}},pointLightShadows:{value:[],properties:{shadowIntensity:1,shadowBias:{},shadowNormalBias:{},shadowRadius:{},shadowMapSize:{},shadowCameraNear:{},shadowCameraFar:{}}},pointShadowMatrix:{value:[]},hemisphereLights:{value:[],properties:{direction:{},skyColor:{},groundColor:{}}},rectAreaLights:{value:[],properties:{color:{},position:{},width:{},height:{}}},ltc_1:{value:null},ltc_2:{value:null},probesSH:{value:null},probesMin:{value:new I},probesMax:{value:new I},probesResolution:{value:new I}},points:{diffuse:{value:new Xt(16777215)},opacity:{value:1},size:{value:1},scale:{value:1},map:{value:null},alphaMap:{value:null},alphaMapTransform:{value:new Kt},alphaTest:{value:0},uvTransform:{value:new Kt}},sprite:{diffuse:{value:new Xt(16777215)},opacity:{value:1},center:{value:new at(.5,.5)},rotation:{value:0},map:{value:null},mapTransform:{value:new Kt},alphaMap:{value:null},alphaMapTransform:{value:new Kt},alphaTest:{value:0}}},Qe={basic:{uniforms:Ye([wt.common,wt.specularmap,wt.envmap,wt.aomap,wt.lightmap,wt.fog]),vertexShader:Qt.meshbasic_vert,fragmentShader:Qt.meshbasic_frag},lambert:{uniforms:Ye([wt.common,wt.specularmap,wt.envmap,wt.aomap,wt.lightmap,wt.emissivemap,wt.bumpmap,wt.normalmap,wt.displacementmap,wt.fog,wt.lights,{emissive:{value:new Xt(0)},envMapIntensity:{value:1}}]),vertexShader:Qt.meshlambert_vert,fragmentShader:Qt.meshlambert_frag},phong:{uniforms:Ye([wt.common,wt.specularmap,wt.envmap,wt.aomap,wt.lightmap,wt.emissivemap,wt.bumpmap,wt.normalmap,wt.displacementmap,wt.fog,wt.lights,{emissive:{value:new Xt(0)},specular:{value:new Xt(1118481)},shininess:{value:30},envMapIntensity:{value:1}}]),vertexShader:Qt.meshphong_vert,fragmentShader:Qt.meshphong_frag},standard:{uniforms:Ye([wt.common,wt.envmap,wt.aomap,wt.lightmap,wt.emissivemap,wt.bumpmap,wt.normalmap,wt.displacementmap,wt.roughnessmap,wt.metalnessmap,wt.fog,wt.lights,{emissive:{value:new Xt(0)},roughness:{value:1},metalness:{value:0},envMapIntensity:{value:1}}]),vertexShader:Qt.meshphysical_vert,fragmentShader:Qt.meshphysical_frag},toon:{uniforms:Ye([wt.common,wt.aomap,wt.lightmap,wt.emissivemap,wt.bumpmap,wt.normalmap,wt.displacementmap,wt.gradientmap,wt.fog,wt.lights,{emissive:{value:new Xt(0)}}]),vertexShader:Qt.meshtoon_vert,fragmentShader:Qt.meshtoon_frag},matcap:{uniforms:Ye([wt.common,wt.bumpmap,wt.normalmap,wt.displacementmap,wt.fog,{matcap:{value:null}}]),vertexShader:Qt.meshmatcap_vert,fragmentShader:Qt.meshmatcap_frag},points:{uniforms:Ye([wt.points,wt.fog]),vertexShader:Qt.points_vert,fragmentShader:Qt.points_frag},dashed:{uniforms:Ye([wt.common,wt.fog,{scale:{value:1},dashSize:{value:1},totalSize:{value:2}}]),vertexShader:Qt.linedashed_vert,fragmentShader:Qt.linedashed_frag},depth:{uniforms:Ye([wt.common,wt.displacementmap]),vertexShader:Qt.depth_vert,fragmentShader:Qt.depth_frag},normal:{uniforms:Ye([wt.common,wt.bumpmap,wt.normalmap,wt.displacementmap,{opacity:{value:1}}]),vertexShader:Qt.meshnormal_vert,fragmentShader:Qt.meshnormal_frag},sprite:{uniforms:Ye([wt.sprite,wt.fog]),vertexShader:Qt.sprite_vert,fragmentShader:Qt.sprite_frag},background:{uniforms:{uvTransform:{value:new Kt},t2D:{value:null},backgroundIntensity:{value:1}},vertexShader:Qt.background_vert,fragmentShader:Qt.background_frag},backgroundCube:{uniforms:{envMap:{value:null},backgroundBlurriness:{value:0},backgroundIntensity:{value:1},backgroundRotation:{value:new Kt}},vertexShader:Qt.backgroundCube_vert,fragmentShader:Qt.backgroundCube_frag},cube:{uniforms:{tCube:{value:null},tFlip:{value:-1},opacity:{value:1}},vertexShader:Qt.cube_vert,fragmentShader:Qt.cube_frag},equirect:{uniforms:{tEquirect:{value:null}},vertexShader:Qt.equirect_vert,fragmentShader:Qt.equirect_frag},distance:{uniforms:Ye([wt.common,wt.displacementmap,{referencePosition:{value:new I},nearDistance:{value:1},farDistance:{value:1e3}}]),vertexShader:Qt.distance_vert,fragmentShader:Qt.distance_frag},shadow:{uniforms:Ye([wt.lights,wt.fog,{color:{value:new Xt(0)},opacity:{value:1}}]),vertexShader:Qt.shadow_vert,fragmentShader:Qt.shadow_frag}};Qe.physical={uniforms:Ye([Qe.standard.uniforms,{clearcoat:{value:0},clearcoatMap:{value:null},clearcoatMapTransform:{value:new Kt},clearcoatNormalMap:{value:null},clearcoatNormalMapTransform:{value:new Kt},clearcoatNormalScale:{value:new at(1,1)},clearcoatRoughness:{value:0},clearcoatRoughnessMap:{value:null},clearcoatRoughnessMapTransform:{value:new Kt},dispersion:{value:0},retroreflectivity:{value:0},iridescence:{value:0},iridescenceMap:{value:null},iridescenceMapTransform:{value:new Kt},iridescenceIOR:{value:1.3},iridescenceThicknessMinimum:{value:100},iridescenceThicknessMaximum:{value:400},iridescenceThicknessMap:{value:null},iridescenceThicknessMapTransform:{value:new Kt},sheen:{value:0},sheenColor:{value:new Xt(0)},sheenColorMap:{value:null},sheenColorMapTransform:{value:new Kt},sheenRoughness:{value:1},sheenRoughnessMap:{value:null},sheenRoughnessMapTransform:{value:new Kt},transmission:{value:0},transmissionMap:{value:null},transmissionMapTransform:{value:new Kt},transmissionSamplerSize:{value:new at},transmissionSamplerMap:{value:null},thickness:{value:0},thicknessMap:{value:null},thicknessMapTransform:{value:new Kt},attenuationDistance:{value:0},attenuationColor:{value:new Xt(0)},specularColor:{value:new Xt(1,1,1)},specularColorMap:{value:null},specularColorMapTransform:{value:new Kt},specularIntensity:{value:1},specularIntensityMap:{value:null},specularIntensityMapTransform:{value:new Kt},anisotropyVector:{value:new at},anisotropyMap:{value:null},anisotropyMapTransform:{value:new Kt}}]),vertexShader:Qt.meshphysical_vert,fragmentShader:Qt.meshphysical_frag};var pl={r:0,b:0,g:0},ig=new re,Lh=new Kt;Lh.set(-1,0,0,0,1,0,0,0,1);function sg(i,t,e,n,s,r){let o=new Xt(0),a=s===!0?0:1,l,c,d=null,h=0,u=null;function f(M){let E=M.isScene===!0?M.background:null;if(E&&E.isTexture){let x=M.backgroundBlurriness>0;E=t.get(E,x)}return E}function m(M){let E=!1,x=f(M);x===null?g(o,a):x&&x.isColor&&(g(x,1),E=!0);let _=i.xr.getEnvironmentBlendMode();_==="additive"?e.buffers.color.setClear(0,0,0,1,r):_==="alpha-blend"&&e.buffers.color.setClear(0,0,0,0,r),(i.autoClear||E)&&(e.buffers.depth.setTest(!0),e.buffers.depth.setMask(!0),e.buffers.color.setMask(!0),i.clear(i.autoClearColor,i.autoClearDepth,i.autoClearStencil))}function y(M,E){let x=f(E);x&&(x.isCubeTexture||x.mapping===Zr)?(c===void 0&&(c=new se(new Ts(1,1,1),new pe({name:"BackgroundCubeMaterial",uniforms:Hi(Qe.backgroundCube.uniforms),vertexShader:Qe.backgroundCube.vertexShader,fragmentShader:Qe.backgroundCube.fragmentShader,side:je,depthTest:!1,depthWrite:!1,fog:!1,allowOverride:!1})),c.geometry.deleteAttribute("normal"),c.geometry.deleteAttribute("uv"),c.onBeforeRender=function(_,S,A){this.matrixWorld.copyPosition(A.matrixWorld)},Object.defineProperty(c.material,"envMap",{get:function(){return this.uniforms.envMap.value}}),n.update(c)),c.material.uniforms.envMap.value=x,c.material.uniforms.backgroundBlurriness.value=E.backgroundBlurriness,c.material.uniforms.backgroundIntensity.value=E.backgroundIntensity,c.material.uniforms.backgroundRotation.value.setFromMatrix4(ig.makeRotationFromEuler(E.backgroundRotation)).transpose(),x.isCubeTexture&&x.isRenderTargetTexture===!1&&c.material.uniforms.backgroundRotation.value.premultiply(Lh),c.material.toneMapped=ie.getTransfer(x.colorSpace)!==he,(d!==x||h!==x.version||u!==i.toneMapping)&&(c.material.needsUpdate=!0,d=x,h=x.version,u=i.toneMapping),c.layers.enableAll(),M.unshift(c,c.geometry,c.material,0,0,null)):x&&x.isTexture&&(l===void 0&&(l=new se(new si(2,2),new pe({name:"BackgroundMaterial",uniforms:Hi(Qe.background.uniforms),vertexShader:Qe.background.vertexShader,fragmentShader:Qe.background.fragmentShader,side:bi,depthTest:!1,depthWrite:!1,fog:!1,allowOverride:!1})),l.geometry.deleteAttribute("normal"),Object.defineProperty(l.material,"map",{get:function(){return this.uniforms.t2D.value}}),n.update(l)),l.material.uniforms.t2D.value=x,l.material.uniforms.backgroundIntensity.value=E.backgroundIntensity,l.material.toneMapped=ie.getTransfer(x.colorSpace)!==he,x.matrixAutoUpdate===!0&&x.updateMatrix(),l.material.uniforms.uvTransform.value.copy(x.matrix),(d!==x||h!==x.version||u!==i.toneMapping)&&(l.material.needsUpdate=!0,d=x,h=x.version,u=i.toneMapping),l.layers.enableAll(),M.unshift(l,l.geometry,l.material,0,0,null))}function g(M,E){M.getRGB(pl,qc(i)),e.buffers.color.setClear(pl.r,pl.g,pl.b,E,r)}function p(){c!==void 0&&(c.geometry.dispose(),c.material.dispose(),c=void 0),l!==void 0&&(l.geometry.dispose(),l.material.dispose(),l=void 0)}return{getClearColor:function(){return o},setClearColor:function(M,E=1){o.set(M),a=E,g(o,a)},getClearAlpha:function(){return a},setClearAlpha:function(M){a=M,g(o,a)},render:m,addToRenderList:y,dispose:p}}function rg(i,t){let e=i.getParameter(i.MAX_VERTEX_ATTRIBS),n={},s=u(null),r=s,o=!1;function a(N,F,z,L,V){let $=!1,J=h(N,L,z,F);r!==J&&(r=J,c(r.object)),$=f(N,L,z,V),$&&m(N,L,z,V),V!==null&&t.update(V,i.ELEMENT_ARRAY_BUFFER),($||o)&&(o=!1,x(N,F,z,L),V!==null&&i.bindBuffer(i.ELEMENT_ARRAY_BUFFER,t.get(V).buffer))}function l(){return i.createVertexArray()}function c(N){return i.bindVertexArray(N)}function d(N){return i.deleteVertexArray(N)}function h(N,F,z,L){let V=L.wireframe===!0,$=n[F.id];$===void 0&&($={},n[F.id]=$);let J=N.isInstancedMesh===!0?N.id:0,rt=$[J];rt===void 0&&(rt={},$[J]=rt);let k=rt[z.id];k===void 0&&(k={},rt[z.id]=k);let Z=k[V];return Z===void 0&&(Z=u(l()),k[V]=Z),Z}function u(N){let F=[],z=[],L=[];for(let V=0;V<e;V++)F[V]=0,z[V]=0,L[V]=0;return{geometry:null,program:null,wireframe:!1,newAttributes:F,enabledAttributes:z,attributeDivisors:L,object:N,attributes:{},index:null}}function f(N,F,z,L){let V=r.attributes,$=F.attributes,J=0,rt=z.getAttributes();for(let k in rt)if(rt[k].location>=0){let U=V[k],st=$[k];if(st===void 0&&(k==="instanceMatrix"&&N.instanceMatrix&&(st=N.instanceMatrix),k==="instanceColor"&&N.instanceColor&&(st=N.instanceColor)),U===void 0||U.attribute!==st||st&&U.data!==st.data)return!0;J++}return r.attributesNum!==J||r.index!==L}function m(N,F,z,L){let V={},$=F.attributes,J=0,rt=z.getAttributes();for(let k in rt)if(rt[k].location>=0){let U=$[k];U===void 0&&(k==="instanceMatrix"&&N.instanceMatrix&&(U=N.instanceMatrix),k==="instanceColor"&&N.instanceColor&&(U=N.instanceColor));let st={};st.attribute=U,U&&U.data&&(st.data=U.data),V[k]=st,J++}r.attributes=V,r.attributesNum=J,r.index=L}function y(){let N=r.newAttributes;for(let F=0,z=N.length;F<z;F++)N[F]=0}function g(N){p(N,0)}function p(N,F){let z=r.newAttributes,L=r.enabledAttributes,V=r.attributeDivisors;z[N]=1,L[N]===0&&(i.enableVertexAttribArray(N),L[N]=1),V[N]!==F&&(i.vertexAttribDivisor(N,F),V[N]=F)}function M(){let N=r.newAttributes,F=r.enabledAttributes;for(let z=0,L=F.length;z<L;z++)F[z]!==N[z]&&(i.disableVertexAttribArray(z),F[z]=0)}function E(N,F,z,L,V,$,J){J===!0?i.vertexAttribIPointer(N,F,z,V,$):i.vertexAttribPointer(N,F,z,L,V,$)}function x(N,F,z,L){y();let V=L.attributes,$=z.getAttributes(),J=F.defaultAttributeValues;for(let rt in $){let k=$[rt];if(k.location>=0){let Z=V[rt];if(Z===void 0&&(rt==="instanceMatrix"&&N.instanceMatrix&&(Z=N.instanceMatrix),rt==="instanceColor"&&N.instanceColor&&(Z=N.instanceColor)),Z!==void 0){let U=Z.normalized,st=Z.itemSize,ot=t.get(Z);if(ot===void 0)continue;let lt=ot.buffer,It=ot.type,bt=ot.bytesPerElement,q=It===i.INT||It===i.UNSIGNED_INT||Z.gpuType===Ia;if(Z.isInterleavedBufferAttribute){let Y=Z.data,ct=Y.stride,mt=Z.offset;if(Y.isInstancedInterleavedBuffer){for(let et=0;et<k.locationSize;et++)p(k.location+et,Y.meshPerAttribute);N.isInstancedMesh!==!0&&L._maxInstanceCount===void 0&&(L._maxInstanceCount=Y.meshPerAttribute*Y.count)}else for(let et=0;et<k.locationSize;et++)g(k.location+et);i.bindBuffer(i.ARRAY_BUFFER,lt);for(let et=0;et<k.locationSize;et++)E(k.location+et,st/k.locationSize,It,U,ct*bt,(mt+st/k.locationSize*et)*bt,q)}else{if(Z.isInstancedBufferAttribute){for(let Y=0;Y<k.locationSize;Y++)p(k.location+Y,Z.meshPerAttribute);N.isInstancedMesh!==!0&&L._maxInstanceCount===void 0&&(L._maxInstanceCount=Z.meshPerAttribute*Z.count)}else for(let Y=0;Y<k.locationSize;Y++)g(k.location+Y);i.bindBuffer(i.ARRAY_BUFFER,lt);for(let Y=0;Y<k.locationSize;Y++)E(k.location+Y,st/k.locationSize,It,U,st*bt,st/k.locationSize*Y*bt,q)}}else if(J!==void 0){let U=J[rt];if(U!==void 0)switch(U.length){case 2:i.vertexAttrib2fv(k.location,U);break;case 3:i.vertexAttrib3fv(k.location,U);break;case 4:i.vertexAttrib4fv(k.location,U);break;default:i.vertexAttrib1fv(k.location,U)}}}}M()}function _(){T();for(let N in n){let F=n[N];for(let z in F){let L=F[z];for(let V in L){let $=L[V];for(let J in $)d($[J].object),delete $[J];delete L[V]}}delete n[N]}}function S(N){if(n[N.id]===void 0)return;let F=n[N.id];for(let z in F){let L=F[z];for(let V in L){let $=L[V];for(let J in $)d($[J].object),delete $[J];delete L[V]}}delete n[N.id]}function A(N){for(let F in n){let z=n[F];for(let L in z){let V=z[L];if(V[N.id]===void 0)continue;let $=V[N.id];for(let J in $)d($[J].object),delete $[J];delete V[N.id]}}}function b(N){for(let F in n){let z=n[F],L=N.isInstancedMesh===!0?N.id:0,V=z[L];if(V!==void 0){for(let $ in V){let J=V[$];for(let rt in J)d(J[rt].object),delete J[rt];delete V[$]}delete z[L],Object.keys(z).length===0&&delete n[F]}}}function T(){C(),o=!0,r!==s&&(r=s,c(r.object))}function C(){s.geometry=null,s.program=null,s.wireframe=!1}return{setup:a,reset:T,resetDefaultState:C,dispose:_,releaseStatesOfGeometry:S,releaseStatesOfObject:b,releaseStatesOfProgram:A,initAttributes:y,enableAttribute:g,disableUnusedAttributes:M}}function og(i,t,e){let n;function s(l){n=l}function r(l,c){i.drawArrays(n,l,c),e.update(c,n,1)}function o(l,c,d){d!==0&&(i.drawArraysInstanced(n,l,c,d),e.update(c,n,d))}function a(l,c,d){if(d===0)return;t.get("WEBGL_multi_draw").multiDrawArraysWEBGL(n,l,0,c,0,d);let u=0;for(let f=0;f<d;f++)u+=c[f];e.update(u,n,1)}this.setMode=s,this.render=r,this.renderInstances=o,this.renderMultiDraw=a}function ag(i,t,e,n){let s;function r(){if(s!==void 0)return s;if(t.has("EXT_texture_filter_anisotropic")===!0){let A=t.get("EXT_texture_filter_anisotropic");s=i.getParameter(A.MAX_TEXTURE_MAX_ANISOTROPY_EXT)}else s=0;return s}function o(A){return!(A!==pn&&n.convert(A)!==i.getParameter(i.IMPLEMENTATION_COLOR_READ_FORMAT))}function a(A){let b=A===Be&&(t.has("EXT_color_buffer_half_float")||t.has("EXT_color_buffer_float"));return!(A!==en&&A!==wn&&!b&&n.convert(A)!==i.getParameter(i.IMPLEMENTATION_COLOR_READ_TYPE))}function l(A){if(A==="highp"){if(i.getShaderPrecisionFormat(i.VERTEX_SHADER,i.HIGH_FLOAT).precision>0&&i.getShaderPrecisionFormat(i.FRAGMENT_SHADER,i.HIGH_FLOAT).precision>0)return"highp";A="mediump"}return A==="mediump"&&i.getShaderPrecisionFormat(i.VERTEX_SHADER,i.MEDIUM_FLOAT).precision>0&&i.getShaderPrecisionFormat(i.FRAGMENT_SHADER,i.MEDIUM_FLOAT).precision>0?"mediump":"lowp"}let c=e.precision!==void 0?e.precision:"highp",d=l(c);d!==c&&(Yt("WebGLRenderer:",c,"not supported, using",d,"instead."),c=d);let h=e.logarithmicDepthBuffer===!0,u=e.reversedDepthBuffer===!0&&t.has("EXT_clip_control");e.reversedDepthBuffer===!0&&u===!1&&Yt("WebGLRenderer: Unable to use reversed depth buffer due to missing EXT_clip_control extension. Fallback to default depth buffer.");let f=i.getParameter(i.MAX_TEXTURE_IMAGE_UNITS),m=i.getParameter(i.MAX_VERTEX_TEXTURE_IMAGE_UNITS),y=i.getParameter(i.MAX_TEXTURE_SIZE),g=i.getParameter(i.MAX_CUBE_MAP_TEXTURE_SIZE),p=i.getParameter(i.MAX_VERTEX_ATTRIBS),M=i.getParameter(i.MAX_VERTEX_UNIFORM_VECTORS),E=i.getParameter(i.MAX_VARYING_VECTORS),x=i.getParameter(i.MAX_FRAGMENT_UNIFORM_VECTORS),_=i.getParameter(i.MAX_SAMPLES),S=i.getParameter(i.SAMPLES);return{isWebGL2:!0,getMaxAnisotropy:r,getMaxPrecision:l,textureFormatReadable:o,textureTypeReadable:a,precision:c,logarithmicDepthBuffer:h,reversedDepthBuffer:u,maxTextures:f,maxVertexTextures:m,maxTextureSize:y,maxCubemapSize:g,maxAttributes:p,maxVertexUniforms:M,maxVaryings:E,maxFragmentUniforms:x,maxSamples:_,samples:S}}function lg(i){let t=this,e=null,n=0,s=!1,r=!1,o=new on,a=new Kt,l={value:null,needsUpdate:!1};this.uniform=l,this.numPlanes=0,this.numIntersection=0,this.init=function(h,u){let f=h.length!==0||u||n!==0||s;return s=u,n=h.length,f},this.beginShadows=function(){r=!0,d(null)},this.endShadows=function(){r=!1},this.setGlobalState=function(h,u){e=d(h,u,0)},this.setState=function(h,u,f){let m=h.clippingPlanes,y=h.clipIntersection,g=h.clipShadows,p=i.get(h);if(!s||m===null||m.length===0||r&&!g)r?d(null):c();else{let M=r?0:n,E=M*4,x=p.clippingState||null;l.value=x,x=d(m,u,E,f);for(let _=0;_!==E;++_)x[_]=e[_];p.clippingState=x,this.numIntersection=y?this.numPlanes:0,this.numPlanes+=M}};function c(){l.value!==e&&(l.value=e,l.needsUpdate=n>0),t.numPlanes=n,t.numIntersection=0}function d(h,u,f,m){let y=h!==null?h.length:0,g=null;if(y!==0){if(g=l.value,m!==!0||g===null){let p=f+y*4,M=u.matrixWorldInverse;a.getNormalMatrix(M),(g===null||g.length<p)&&(g=new Float32Array(p));for(let E=0,x=f;E!==y;++E,x+=4)o.copy(h[E]).applyMatrix4(M,a),o.normal.toArray(g,x),g[x+3]=o.constant}l.value=g,l.needsUpdate=!0}return t.numPlanes=y,t.numIntersection=0,g}}var Hs=4,cg=6,ug=20,hg=256,ro=new kn,uh=new Xt,Jc=null,Kc=0,jc=0,Qc=!1,dg=new I,Vi=new I,gl=class{constructor(t){this._renderer=t,this._pingPongRenderTarget=null,this._lodMax=0,this._cubeSize=0,this._sizeLods=[],this._lodMeshes=[],this._backgroundBox=null,this._cubemapMaterial=null,this._equirectMaterial=null,this._blurMaterial=null,this._ggxMaterial=null}fromScene(t,e=0,n=.1,s=100,r={}){let{size:o=256,position:a=dg}=r;Jc=this._renderer.getRenderTarget(),Kc=this._renderer.getActiveCubeFace(),jc=this._renderer.getActiveMipmapLevel(),Qc=this._renderer.xr.enabled,this._renderer.xr.enabled=!1,this._setSize(o);let l=this._allocateTargets();return l.depthBuffer=!0,this._sceneToCubeUV(t,n,s,l,a),e>0&&this._blur(l,0,0,e),this._applyPMREM(l),this._cleanup(l),l}fromEquirectangular(t,e=null){return this._fromTexture(t,e)}fromCubemap(t,e=null){return this._fromTexture(t,e)}compileCubemapShader(){this._cubemapMaterial===null&&(this._cubemapMaterial=fh(),this._compileMaterial(this._cubemapMaterial))}compileEquirectangularShader(){this._equirectMaterial===null&&(this._equirectMaterial=dh(),this._compileMaterial(this._equirectMaterial))}dispose(){this._dispose(),this._cubemapMaterial!==null&&this._cubemapMaterial.dispose(),this._equirectMaterial!==null&&this._equirectMaterial.dispose(),this._backgroundBox!==null&&(this._backgroundBox.geometry.dispose(),this._backgroundBox.material.dispose())}_setSize(t){this._lodMax=Math.floor(Math.log2(t)),this._cubeSize=Math.pow(2,this._lodMax)}_dispose(){this._blurMaterial!==null&&this._blurMaterial.dispose(),this._ggxMaterial!==null&&this._ggxMaterial.dispose(),this._pingPongRenderTarget!==null&&this._pingPongRenderTarget.dispose();for(let t=0;t<this._lodMeshes.length;t++)this._lodMeshes[t].geometry.dispose()}_cleanup(t){this._renderer.setRenderTarget(Jc,Kc,jc),this._renderer.xr.enabled=Qc,t.scissorTest=!1,ks(t,0,0,t.width,t.height)}_fromTexture(t,e){t.mapping===Mi||t.mapping===ki?this._setSize(t.image.length===0?16:t.image[0].width||t.image[0].image.width):this._setSize(t.image.width/4),Jc=this._renderer.getRenderTarget(),Kc=this._renderer.getActiveCubeFace(),jc=this._renderer.getActiveMipmapLevel(),Qc=this._renderer.xr.enabled,this._renderer.xr.enabled=!1;let n=e||this._allocateTargets();return this._textureToCubeUV(t,n),this._applyPMREM(n),this._cleanup(n),n}_allocateTargets(){let t=3*Math.max(this._cubeSize,112),e=4*this._cubeSize,n={magFilter:Ne,minFilter:Ne,generateMipmaps:!1,type:Be,format:pn,colorSpace:dr,depthBuffer:!1},s=hh(t,e,n);if(this._pingPongRenderTarget===null||this._pingPongRenderTarget.width!==t||this._pingPongRenderTarget.height!==e){this._pingPongRenderTarget!==null&&this._dispose(),this._pingPongRenderTarget=hh(t,e,n);let{_lodMax:r}=this;({lodMeshes:this._lodMeshes,sizeLods:this._sizeLods}=fg(r)),this._blurMaterial=mg(r,t,e),this._ggxMaterial=pg(r,t,e)}return s}_compileMaterial(t){let e=new se(new fe,t);this._renderer.compile(e,ro)}_sceneToCubeUV(t,e,n,s,r){let l=new Je(90,1,e,n),c=[1,-1,1,1,1,1],d=[1,1,1,-1,-1,-1],h=this._renderer,u=h.autoClear,f=h.toneMapping;h.getClearColor(uh),h.toneMapping=Mn,h.autoClear=!1,h.state.buffers.depth.getReversed()&&(h.setRenderTarget(s),h.clearDepth(),h.setRenderTarget(null)),this._backgroundBox===null&&(this._backgroundBox=new se(new Ts,new Fe({name:"PMREM.Background",side:je,depthWrite:!1,depthTest:!1})));let y=this._backgroundBox,g=y.material,p=!1,M=t.background;M?M.isColor&&(g.color.copy(M),t.background=null,p=!0):(g.color.copy(uh),p=!0);for(let E=0;E<6;E++){let x=E%3;x===0?(l.up.set(0,c[E],0),l.position.set(r.x,r.y,r.z),l.lookAt(r.x+d[E],r.y,r.z)):x===1?(l.up.set(0,0,c[E]),l.position.set(r.x,r.y,r.z),l.lookAt(r.x,r.y+d[E],r.z)):(l.up.set(0,c[E],0),l.position.set(r.x,r.y,r.z),l.lookAt(r.x,r.y,r.z+d[E]));let _=this._cubeSize;ks(s,x*_,E>2?_:0,_,_),h.setRenderTarget(s),p&&h.render(y,l),h.render(t,l)}h.toneMapping=f,h.autoClear=u,t.background=M}_textureToCubeUV(t,e){let n=this._renderer,s=t.mapping===Mi||t.mapping===ki;s?(this._cubemapMaterial===null&&(this._cubemapMaterial=fh()),this._cubemapMaterial.uniforms.flipEnvMap.value=t.isRenderTargetTexture===!1?-1:1):this._equirectMaterial===null&&(this._equirectMaterial=dh());let r=s?this._cubemapMaterial:this._equirectMaterial,o=this._lodMeshes[0];o.material=r;let a=r.uniforms;a.envMap.value=t;let l=this._cubeSize;ks(e,0,0,3*l,2*l),n.setRenderTarget(e),n.render(o,ro)}_applyPMREM(t){let e=this._renderer,n=e.autoClear;e.autoClear=!1;let s=this._lodMeshes.length;for(let r=1;r<s;r++)this._applyGGXFilter(t,r-1,r);e.autoClear=n}_applyGGXFilter(t,e,n){let s=this._renderer,r=this._pingPongRenderTarget,o=this._ggxMaterial,a=this._lodMeshes[n];a.material=o;let l=o.uniforms,c=n/(this._lodMeshes.length-1),d=e/(this._lodMeshes.length-1),h=Math.sqrt(c*c-d*d),u=c*1.25,f=h*u,{_lodMax:m}=this,y=this._sizeLods[n],g=3*y*(n>m-Hs?n-m+Hs:0),p=4*(this._cubeSize-y);l.envMap.value=t.texture,l.roughness.value=f,l.mipInt.value=m-e,ks(r,g,p,3*y,2*y),s.setRenderTarget(r),s.render(a,ro),l.envMap.value=r.texture,l.roughness.value=0,l.mipInt.value=m-n,ks(t,g,p,3*y,2*y),s.setRenderTarget(t),s.render(a,ro)}_blur(t,e,n,s){let r=this._pingPongRenderTarget,o=Math.min(s,Math.PI)/Math.SQRT2;this._blurPass(t,r,e,n,o),this._blurPass(r,t,n,n,o)}_blurPass(t,e,n,s,r){let o=this._renderer,a=this._blurMaterial,l=this._lodMeshes[s];l.material=a;let c=a.uniforms;c.envMap.value=t.texture,c.sigma.value=r,c.mipInt.value=this._lodMax-n;let d=this._sizeLods[s],h=3*d*(s>this._lodMax-Hs?s-this._lodMax+Hs:0),u=4*(this._cubeSize-d);ks(e,h,u,3*d,2*d),o.setRenderTarget(e),o.render(l,ro)}};function fg(i){let t=[],e=[],n=i,s=i-Hs+1+cg;for(let r=0;r<s;r++){let o=Math.pow(2,n);t.push(o);let a=1/(o-2),l=-a,c=1+a,d=[l,l,c,l,c,c,l,l,c,c,l,c],h=6,u=6,f=3,m=new Float32Array(f*u*h),y=new Float32Array(f*u*h);for(let p=0;p<h;p++){let M=p%3*2/3-1,E=p>2?0:-1,x=[M,E,0,M+2/3,E,0,M+2/3,E+1,0,M,E,0,M+2/3,E+1,0,M,E+1,0];m.set(x,f*u*p);for(let _=0;_<u;_++){let S=d[_*2]*2-1,A=d[_*2+1]*2-1;p===0?Vi.set(1,A,S):p===1?Vi.set(-S,1,-A):p===2?Vi.set(-S,A,1):p===3?Vi.set(-1,A,-S):p===4?Vi.set(-S,-1,A):Vi.set(S,A,-1),Vi.toArray(y,(p*u+_)*f)}}let g=new fe;g.setAttribute("position",new Ke(m,f)),g.setAttribute("outputDirection",new Ke(y,f)),e.push(new se(g,null)),n>Hs&&n--}return{lodMeshes:e,sizeLods:t}}function hh(i,t,e){let n=new Te(i,t,e);return n.texture.mapping=Zr,n.texture.name="PMREM.cubeUv",n.scissorTest=!0,n}function ks(i,t,e,n,s){i.viewport.set(t,e,n,s),i.scissor.set(t,e,n,s)}function pg(i,t,e){return new pe({name:"PMREMGGXConvolution",defines:{GGX_SAMPLES:hg,CUBEUV_TEXEL_WIDTH:1/t,CUBEUV_TEXEL_HEIGHT:1/e,CUBEUV_MAX_MIP:`${i}.0`},uniforms:{envMap:{value:null},roughness:{value:0},mipInt:{value:0}},vertexShader:_l(),fragmentShader:`

			precision highp float;
			precision highp int;

			varying vec3 vOutputDirection;

			uniform sampler2D envMap;
			uniform float roughness;
			uniform float mipInt;

			#define ENVMAP_TYPE_CUBE_UV
			#include <cube_uv_reflection_fragment>

			#define PI 3.14159265359

			// Van der Corput radical inverse
			float radicalInverse_VdC(uint bits) {
				bits = (bits << 16u) | (bits >> 16u);
				bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
				bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
				bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
				bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
				return float(bits) * 2.3283064365386963e-10; // / 0x100000000
			}

			// Hammersley sequence
			vec2 hammersley(uint i, uint N) {
				return vec2(float(i) / float(N), radicalInverse_VdC(i));
			}

			// GGX VNDF importance sampling (Eric Heitz 2018)
			// "Sampling the GGX Distribution of Visible Normals"
			// https://jcgt.org/published/0007/04/01/
			vec3 importanceSampleGGX_VNDF(vec2 Xi, vec3 V, float roughness) {
				float alpha = roughness * roughness;

				// Section 4.1: Orthonormal basis
				vec3 T1 = vec3(1.0, 0.0, 0.0);
				vec3 T2 = cross(V, T1);

				// Section 4.2: Parameterization of projected area
				float r = sqrt(Xi.x);
				float phi = 2.0 * PI * Xi.y;
				float t1 = r * cos(phi);
				float t2 = r * sin(phi);
				float s = 0.5 * (1.0 + V.z);
				t2 = (1.0 - s) * sqrt(1.0 - t1 * t1) + s * t2;

				// Section 4.3: Reprojection onto hemisphere
				vec3 Nh = t1 * T1 + t2 * T2 + sqrt(max(0.0, 1.0 - t1 * t1 - t2 * t2)) * V;

				// Section 3.4: Transform back to ellipsoid configuration
				return normalize(vec3(alpha * Nh.x, alpha * Nh.y, max(0.0, Nh.z)));
			}

			void main() {
				vec3 N = normalize(vOutputDirection);
				vec3 V = N; // Assume view direction equals normal for pre-filtering

				vec3 prefilteredColor = vec3(0.0);
				float totalWeight = 0.0;

				// For very low roughness, just sample the environment directly
				if (roughness < 0.001) {
					gl_FragColor = vec4(bilinearCubeUV(envMap, N, mipInt), 1.0);
					return;
				}

				// Tangent space basis for VNDF sampling
				vec3 up = abs(N.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
				vec3 tangent = normalize(cross(up, N));
				vec3 bitangent = cross(N, tangent);

				for(uint i = 0u; i < uint(GGX_SAMPLES); i++) {
					vec2 Xi = hammersley(i, uint(GGX_SAMPLES));

					// For PMREM, V = N, so in tangent space V is always (0, 0, 1)
					vec3 H_tangent = importanceSampleGGX_VNDF(Xi, vec3(0.0, 0.0, 1.0), roughness);

					// Transform H back to world space
					vec3 H = normalize(tangent * H_tangent.x + bitangent * H_tangent.y + N * H_tangent.z);
					vec3 L = normalize(2.0 * dot(V, H) * H - V);

					float NdotL = max(dot(N, L), 0.0);

					if(NdotL > 0.0) {
						// Sample environment at fixed mip level
						// VNDF importance sampling handles the distribution filtering
						vec3 sampleColor = bilinearCubeUV(envMap, L, mipInt);

						// Weight by NdotL for the split-sum approximation
						// VNDF PDF naturally accounts for the visible microfacet distribution
						prefilteredColor += sampleColor * NdotL;
						totalWeight += NdotL;
					}
				}

				if (totalWeight > 0.0) {
					prefilteredColor = prefilteredColor / totalWeight;
				}

				gl_FragColor = vec4(prefilteredColor, 1.0);
			}
		`,blending:fn,depthTest:!1,depthWrite:!1})}function mg(i,t,e){return new pe({name:"SphericalGaussianBlur",defines:{SAMPLES:ug,CUBEUV_TEXEL_WIDTH:1/t,CUBEUV_TEXEL_HEIGHT:1/e,CUBEUV_MAX_MIP:`${i}.0`},uniforms:{envMap:{value:null},sigma:{value:0},mipInt:{value:0}},vertexShader:_l(),fragmentShader:`

			precision highp float;
			precision highp int;

			varying vec3 vOutputDirection;

			uniform sampler2D envMap;
			uniform float sigma;
			uniform float mipInt;

			#define ENVMAP_TYPE_CUBE_UV
			#include <cube_uv_reflection_fragment>

			#define PI 3.14159265359
			#define GOLDEN_ANGLE 2.39996322973

			void main() {

				if ( sigma == 0.0 ) {

					gl_FragColor = vec4( bilinearCubeUV( envMap, vOutputDirection, mipInt ), 1.0 );
					return;

				}

				vec3 outputDirection = normalize( vOutputDirection );

				vec3 up = abs( outputDirection.z ) < 0.999 ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 );
				vec3 tangent = normalize( cross( up, outputDirection ) );
				vec3 bitangent = cross( outputDirection, tangent );

				// Truncate the kernel at three standard deviations or at the antipode.
				float thetaMax = min( 3.0 * sigma, PI );
				float truncation = 1.0 - exp( - 0.5 * thetaMax * thetaMax / ( sigma * sigma ) );

				vec3 accumColor = vec3( 0.0 );
				float accumWeight = 0.0;

				for ( int i = 0; i < SAMPLES; i ++ ) {

					// Stratified inverse-CDF sampling of the Gaussian, placed on a golden-angle spiral.
					float stratum = ( float( i ) + 0.5 ) / float( SAMPLES );
					float theta = sigma * sqrt( - 2.0 * log( 1.0 - stratum * truncation ) );
					float phi = float( i ) * GOLDEN_ANGLE;

					vec3 offset = cos( phi ) * tangent + sin( phi ) * bitangent;
					vec3 sampleDirection = cos( theta ) * outputDirection + sin( theta ) * offset;

					// Correct the planar sample density to solid angle.
					float weight = sin( theta ) / theta;

					accumColor += weight * bilinearCubeUV( envMap, sampleDirection, mipInt );
					accumWeight += weight;

				}

				gl_FragColor = vec4( accumColor / accumWeight, 1.0 );

			}
		`,blending:fn,depthTest:!1,depthWrite:!1})}function dh(){return new pe({name:"EquirectangularToCubeUV",uniforms:{envMap:{value:null}},vertexShader:_l(),fragmentShader:`

			precision mediump float;
			precision mediump int;

			varying vec3 vOutputDirection;

			uniform sampler2D envMap;

			#include <common>

			void main() {

				vec3 outputDirection = normalize( vOutputDirection );
				vec2 uv = equirectUv( outputDirection );

				gl_FragColor = vec4( texture2D ( envMap, uv ).rgb, 1.0 );

			}
		`,blending:fn,depthTest:!1,depthWrite:!1})}function fh(){return new pe({name:"CubemapToCubeUV",uniforms:{envMap:{value:null},flipEnvMap:{value:-1}},vertexShader:_l(),fragmentShader:`

			precision mediump float;
			precision mediump int;

			uniform float flipEnvMap;

			varying vec3 vOutputDirection;

			uniform samplerCube envMap;

			void main() {

				gl_FragColor = textureCube( envMap, vec3( flipEnvMap * vOutputDirection.x, vOutputDirection.yz ) );

			}
		`,blending:fn,depthTest:!1,depthWrite:!1})}function _l(){return`

		precision mediump float;
		precision mediump int;

		attribute vec3 outputDirection;

		varying vec3 vOutputDirection;

		void main() {

			vOutputDirection = outputDirection;
			gl_Position = vec4( position, 1.0 );

		}
	`}var xl=class extends Te{constructor(t=1,e={}){super(t,t,e),this.isWebGLCubeRenderTarget=!0;let n={width:t,height:t,depth:1},s=[n,n,n,n,n,n];this.texture=new vr(s),this._setTextureOptions(e),this.texture.isRenderTargetTexture=!0}fromEquirectangularTexture(t,e){this.texture.type=e.type,this.texture.colorSpace=e.colorSpace,this.texture.generateMipmaps=e.generateMipmaps,this.texture.minFilter=e.minFilter,this.texture.magFilter=e.magFilter;let n={uniforms:{tEquirect:{value:null}},vertexShader:`

				varying vec3 vWorldDirection;

				vec3 transformDirection( in vec3 dir, in mat4 matrix ) {

					return normalize( ( matrix * vec4( dir, 0.0 ) ).xyz );

				}

				void main() {

					vWorldDirection = transformDirection( position, modelMatrix );

					#include <begin_vertex>
					#include <project_vertex>

				}
			`,fragmentShader:`

				uniform sampler2D tEquirect;

				varying vec3 vWorldDirection;

				#include <common>

				void main() {

					vec3 direction = normalize( vWorldDirection );

					vec2 sampleUV = equirectUv( direction );

					gl_FragColor = texture2D( tEquirect, sampleUV );

				}
			`},s=new Ts(5,5,5),r=new pe({name:"CubemapFromEquirect",uniforms:Hi(n.uniforms),vertexShader:n.vertexShader,fragmentShader:n.fragmentShader,side:je,blending:fn});r.uniforms.tEquirect.value=e;let o=new se(s,r),a=e.minFilter;return e.minFilter===Gn&&(e.minFilter=Ne),new Ea(1,10,this).update(t,o),e.minFilter=a,o.geometry.dispose(),o.material.dispose(),this}clear(t,e=!0,n=!0,s=!0){let r=t.getRenderTarget();for(let o=0;o<6;o++)t.setRenderTarget(this,o),t.clear(e,n,s);t.setRenderTarget(r)}};function gg(i){let t=new WeakMap,e=new WeakMap,n=null;function s(u,f=!1){return u==null?null:f?o(u):r(u)}function r(u){if(u&&u.isTexture){let f=u.mapping;if(f===Bs||f===Ra)if(t.has(u)){let m=t.get(u).texture;return a(m,u.mapping)}else{let m=u.image;if(m&&m.height>0){let y=new xl(m.height);return y.fromEquirectangularTexture(i,u),t.set(u,y),u.addEventListener("dispose",c),a(y.texture,u.mapping)}else return null}}return u}function o(u){if(u&&u.isTexture){let f=u.mapping,m=f===Bs||f===Ra,y=f===Mi||f===ki;if(m||y){let g=e.get(u),p=g!==void 0?g.texture.pmremVersion:0;if(u.isRenderTargetTexture&&u.pmremVersion!==p)return n===null&&(n=new gl(i)),g=m?n.fromEquirectangular(u,g):n.fromCubemap(u,g),g.texture.pmremVersion=u.pmremVersion,e.set(u,g),g.texture;if(g!==void 0)return g.texture;{let M=u.image;return m&&M&&M.height>0||y&&M&&l(M)?(n===null&&(n=new gl(i)),g=m?n.fromEquirectangular(u):n.fromCubemap(u),g.texture.pmremVersion=u.pmremVersion,e.set(u,g),u.addEventListener("dispose",d),g.texture):null}}}return u}function a(u,f){return f===Bs?u.mapping=Mi:f===Ra&&(u.mapping=ki),u}function l(u){let f=0,m=6;for(let y=0;y<m;y++)u[y]!==void 0&&f++;return f===m}function c(u){let f=u.target;f.removeEventListener("dispose",c);let m=t.get(f);m!==void 0&&(t.delete(f),m.dispose())}function d(u){let f=u.target;f.removeEventListener("dispose",d);let m=e.get(f);m!==void 0&&(e.delete(f),m.dispose())}function h(){t=new WeakMap,e=new WeakMap,n!==null&&(n.dispose(),n=null)}return{get:s,dispose:h}}function xg(i){let t={};function e(n){if(t[n]!==void 0)return t[n];let s=i.getExtension(n);return t[n]=s,s}return{has:function(n){return e(n)!==null},init:function(){e("EXT_color_buffer_float"),e("WEBGL_clip_cull_distance"),e("OES_texture_float_linear"),e("EXT_color_buffer_half_float"),e("WEBGL_multisampled_render_to_texture"),e("WEBGL_render_shared_exponent")},get:function(n){let s=e(n);return s===null&&Ui("WebGLRenderer: "+n+" extension not supported."),s}}}function yg(i,t,e,n){let s={},r=new WeakMap;function o(h){let u=h.target;u.index!==null&&t.remove(u.index);for(let m in u.attributes)t.remove(u.attributes[m]);u.removeEventListener("dispose",o),delete s[u.id];let f=r.get(u);f&&(t.remove(f),r.delete(u)),n.releaseStatesOfGeometry(u),u.isInstancedBufferGeometry===!0&&delete u._maxInstanceCount,e.memory.geometries--}function a(h,u){return s[u.id]===!0||(u.addEventListener("dispose",o),s[u.id]=!0,e.memory.geometries++),u}function l(h){let u=h.attributes;for(let f in u)t.update(u[f],i.ARRAY_BUFFER)}function c(h){let u=[],f=h.index,m=h.attributes.position,y=0;if(m===void 0)return;if(f!==null){let M=f.array;y=f.version;for(let E=0,x=M.length;E<x;E+=3){let _=M[E+0],S=M[E+1],A=M[E+2];u.push(_,S,S,A,A,_)}}else{let M=m.array;y=m.version;for(let E=0,x=M.length/3-1;E<x;E+=3){let _=E+0,S=E+1,A=E+2;u.push(_,S,S,A,A,_)}}let g=new(m.count>=65535?yr:xr)(u,1);g.version=y;let p=r.get(h);p&&t.remove(p),r.set(h,g)}function d(h){let u=r.get(h);if(u){let f=h.index;f!==null&&u.version<f.version&&c(h)}else c(h);return r.get(h)}return{get:a,update:l,getWireframeAttribute:d}}function _g(i,t,e){let n;function s(h){n=h}let r,o;function a(h){r=h.type,o=h.bytesPerElement}function l(h,u){i.drawElements(n,u,r,h*o),e.update(u,n,1)}function c(h,u,f){f!==0&&(i.drawElementsInstanced(n,u,r,h*o,f),e.update(u,n,f))}function d(h,u,f){if(f===0)return;t.get("WEBGL_multi_draw").multiDrawElementsWEBGL(n,u,0,r,h,0,f);let y=0;for(let g=0;g<f;g++)y+=u[g];e.update(y,n,1)}this.setMode=s,this.setIndex=a,this.render=l,this.renderInstances=c,this.renderMultiDraw=d}function vg(i){let t={geometries:0,textures:0},e={frame:0,calls:0,triangles:0,points:0,lines:0};function n(r,o,a){switch(e.calls++,o){case i.TRIANGLES:e.triangles+=a*(r/3);break;case i.LINES:e.lines+=a*(r/2);break;case i.LINE_STRIP:e.lines+=a*(r-1);break;case i.LINE_LOOP:e.lines+=a*r;break;case i.POINTS:e.points+=a*r;break;default:$t("WebGLInfo: Unknown draw mode:",o);break}}function s(){e.calls=0,e.triangles=0,e.points=0,e.lines=0}return{memory:t,render:e,programs:null,autoReset:!0,reset:s,update:n}}function bg(i,t,e){let n=new WeakMap,s=new oe;function r(o,a,l){let c=o.morphTargetInfluences,d=a.morphAttributes.position||a.morphAttributes.normal||a.morphAttributes.color,h=d!==void 0?d.length:0,u=n.get(a);if(u===void 0||u.count!==h){let T=function(){A.dispose(),n.delete(a),a.removeEventListener("dispose",T)};u!==void 0&&u.texture.dispose();let f=a.morphAttributes.position!==void 0,m=a.morphAttributes.normal!==void 0,y=a.morphAttributes.color!==void 0,g=a.morphAttributes.position||[],p=a.morphAttributes.normal||[],M=a.morphAttributes.color||[],E=0;f===!0&&(E=1),m===!0&&(E=2),y===!0&&(E=3);let x=a.attributes.position.count*E,_=1;x>t.maxTextureSize&&(_=Math.ceil(x/t.maxTextureSize),x=t.maxTextureSize);let S=new Float32Array(x*_*4*h),A=new mr(S,x,_,h);A.type=wn,A.needsUpdate=!0;let b=E*4;for(let C=0;C<h;C++){let N=g[C],F=p[C],z=M[C],L=x*_*4*C;for(let V=0;V<N.count;V++){let $=V*b;f===!0&&(s.fromBufferAttribute(N,V),S[L+$+0]=s.x,S[L+$+1]=s.y,S[L+$+2]=s.z,S[L+$+3]=0),m===!0&&(s.fromBufferAttribute(F,V),S[L+$+4]=s.x,S[L+$+5]=s.y,S[L+$+6]=s.z,S[L+$+7]=0),y===!0&&(s.fromBufferAttribute(z,V),S[L+$+8]=s.x,S[L+$+9]=s.y,S[L+$+10]=s.z,S[L+$+11]=z.itemSize===4?s.w:1)}}u={count:h,texture:A,size:new at(x,_)},n.set(a,u),a.addEventListener("dispose",T)}if(o.isInstancedMesh===!0&&o.morphTexture!==null)l.getUniforms().setValue(i,"morphTexture",o.morphTexture,e);else{let f=0;for(let y=0;y<c.length;y++)f+=c[y];let m=a.morphTargetsRelative?1:1-f;l.getUniforms().setValue(i,"morphTargetBaseInfluence",m),l.getUniforms().setValue(i,"morphTargetInfluences",c)}l.getUniforms().setValue(i,"morphTargetsTexture",u.texture,e),l.getUniforms().setValue(i,"morphTargetsTextureSize",u.size)}return{update:r}}function Mg(i,t,e,n,s){let r=new WeakMap;function o(c){let d=s.render.frame,h=c.geometry,u=t.get(c,h);if(r.get(u)!==d&&(t.update(u),r.set(u,d)),c.isInstancedMesh&&(c.hasEventListener("dispose",l)===!1&&c.addEventListener("dispose",l),r.get(c)!==d&&(e.update(c.instanceMatrix,i.ARRAY_BUFFER),c.instanceColor!==null&&e.update(c.instanceColor,i.ARRAY_BUFFER),r.set(c,d))),c.isSkinnedMesh){let f=c.skeleton;r.get(f)!==d&&(f.update(),r.set(f,d))}return u}function a(){r=new WeakMap}function l(c){let d=c.target;d.removeEventListener("dispose",l),n.releaseStatesOfObject(d),e.remove(d.instanceMatrix),d.instanceColor!==null&&e.remove(d.instanceColor)}return{update:o,dispose:a}}var Sg={[Ac]:"LINEAR_TONE_MAPPING",[Rc]:"REINHARD_TONE_MAPPING",[Cc]:"CINEON_TONE_MAPPING",[Ic]:"ACES_FILMIC_TONE_MAPPING",[Lc]:"AGX_TONE_MAPPING",[Dc]:"NEUTRAL_TONE_MAPPING",[Pc]:"CUSTOM_TONE_MAPPING"};function wg(i,t,e,n,s,r){let o=new Te(t,e,{type:i,depthBuffer:s,stencilBuffer:r,samples:n?4:0,storeMultisampledDepthBuffer:!1,storeMultisampledStencilBuffer:!1,resolveDepthBuffer:!1,resolveStencilBuffer:!1}),a=null,l=null,c=new fe;c.setAttribute("position",new jt([-1,3,0,-1,-1,0,3,-1,0],3)),c.setAttribute("uv",new jt([0,2,0,0,2,0],2));let d=new Ps({uniforms:{tDiffuse:{value:null}},vertexShader:`
			precision highp float;

			uniform mat4 modelViewMatrix;
			uniform mat4 projectionMatrix;

			attribute vec3 position;
			attribute vec2 uv;

			varying vec2 vUv;

			void main() {
				vUv = uv;
				gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
			}`,fragmentShader:`
			precision highp float;

			uniform sampler2D tDiffuse;

			varying vec2 vUv;

			#include <tonemapping_pars_fragment>
			#include <colorspace_pars_fragment>

			void main() {
				gl_FragColor = texture2D( tDiffuse, vUv );

				#ifdef LINEAR_TONE_MAPPING
					gl_FragColor.rgb = LinearToneMapping( gl_FragColor.rgb );
				#elif defined( REINHARD_TONE_MAPPING )
					gl_FragColor.rgb = ReinhardToneMapping( gl_FragColor.rgb );
				#elif defined( CINEON_TONE_MAPPING )
					gl_FragColor.rgb = CineonToneMapping( gl_FragColor.rgb );
				#elif defined( ACES_FILMIC_TONE_MAPPING )
					gl_FragColor.rgb = ACESFilmicToneMapping( gl_FragColor.rgb );
				#elif defined( AGX_TONE_MAPPING )
					gl_FragColor.rgb = AgXToneMapping( gl_FragColor.rgb );
				#elif defined( NEUTRAL_TONE_MAPPING )
					gl_FragColor.rgb = NeutralToneMapping( gl_FragColor.rgb );
				#elif defined( CUSTOM_TONE_MAPPING )
					gl_FragColor.rgb = CustomToneMapping( gl_FragColor.rgb );
				#endif

				#ifdef SRGB_TRANSFER
					gl_FragColor = sRGBTransferOETF( gl_FragColor );
				#endif
			}`,depthTest:!1,depthWrite:!1}),h=new se(c,d),u=new kn(-1,1,1,-1,0,1),f=null,m=null,y=!1,g,p=null,M=[],E=!1;this.setSize=function(x,_){o.setSize(x,_),a!==null&&a.setSize(x,_),l!==null&&l.setSize(x,_);for(let S=0;S<M.length;S++){let A=M[S];A.setSize&&A.setSize(x,_)}},this.setEffects=function(x){M=x,E=M.length>0&&M[0].isRenderPass===!0;let _=o.width,S=o.height;M.length>0&&a===null&&(a=new Te(_,S,{type:Be,depthBuffer:!1,stencilBuffer:!1}),l=new Te(_,S,{type:Be,depthBuffer:!1,stencilBuffer:!1}));for(let A=0;A<M.length;A++){let b=M[A];b.setSize&&b.setSize(_,S)}},this.begin=function(x,_){if(y||x.toneMapping===Mn&&M.length===0)return!1;if(p=_,_!==null){let S=_.width,A=_.height;(o.width!==S||o.height!==A)&&this.setSize(S,A)}return E===!1&&x.setRenderTarget(o),g=x.toneMapping,x.toneMapping=Mn,!0},this.hasRenderPass=function(){return E},this.end=function(x,_){x.toneMapping=g,y=!0;let S=o,A=a;for(let b=0;b<M.length;b++){let T=M[b];T.enabled!==!1&&(T.render(x,A,S,_),T.needsSwap!==!1&&(S=A,A=A===a?l:a))}if(f!==x.outputColorSpace||m!==x.toneMapping){f=x.outputColorSpace,m=x.toneMapping,d.defines={},ie.getTransfer(f)===he&&(d.defines.SRGB_TRANSFER="");let b=Sg[m];b&&(d.defines[b]=""),d.needsUpdate=!0}d.uniforms.tDiffuse.value=S.texture,x.setRenderTarget(p),x.render(h,u),p=null,y=!1},this.isCompositing=function(){return y},this.dispose=function(){o.dispose(),a!==null&&a.dispose(),l!==null&&l.dispose(),c.dispose(),d.dispose()}}var Dh=new We,n0=new mi(1,1),Uh=new mr,Nh=new ia,Fh=new vr,ph=[],mh=[],gh=new Float32Array(16),xh=new Float32Array(9),yh=new Float32Array(4);function Gs(i,t,e){let n=i[0];if(n<=0||n>0)return i;let s=t*e,r=ph[s];if(r===void 0&&(r=new Float32Array(s),ph[s]=r),t!==0){n.toArray(r,0);for(let o=1,a=0;o!==t;++o)a+=e,i[o].toArray(r,a)}return r}function Ie(i,t){if(i.length!==t.length)return!1;for(let e=0,n=i.length;e<n;e++)if(i[e]!==t[e])return!1;return!0}function Pe(i,t){for(let e=0,n=t.length;e<n;e++)i[e]=t[e]}function vl(i,t){let e=mh[t];e===void 0&&(e=new Int32Array(t),mh[t]=e);for(let n=0;n!==t;++n)e[n]=i.allocateTextureUnit();return e}function Eg(i,t){let e=this.cache;e[0]!==t&&(i.uniform1f(this.addr,t),e[0]=t)}function Tg(i,t){let e=this.cache;if(t.x!==void 0)(e[0]!==t.x||e[1]!==t.y)&&(i.uniform2f(this.addr,t.x,t.y),e[0]=t.x,e[1]=t.y);else{if(Ie(e,t))return;i.uniform2fv(this.addr,t),Pe(e,t)}}function Ag(i,t){let e=this.cache;if(t.x!==void 0)(e[0]!==t.x||e[1]!==t.y||e[2]!==t.z)&&(i.uniform3f(this.addr,t.x,t.y,t.z),e[0]=t.x,e[1]=t.y,e[2]=t.z);else if(t.r!==void 0)(e[0]!==t.r||e[1]!==t.g||e[2]!==t.b)&&(i.uniform3f(this.addr,t.r,t.g,t.b),e[0]=t.r,e[1]=t.g,e[2]=t.b);else{if(Ie(e,t))return;i.uniform3fv(this.addr,t),Pe(e,t)}}function Rg(i,t){let e=this.cache;if(t.x!==void 0)(e[0]!==t.x||e[1]!==t.y||e[2]!==t.z||e[3]!==t.w)&&(i.uniform4f(this.addr,t.x,t.y,t.z,t.w),e[0]=t.x,e[1]=t.y,e[2]=t.z,e[3]=t.w);else{if(Ie(e,t))return;i.uniform4fv(this.addr,t),Pe(e,t)}}function Cg(i,t){let e=this.cache,n=t.elements;if(n===void 0){if(Ie(e,t))return;i.uniformMatrix2fv(this.addr,!1,t),Pe(e,t)}else{if(Ie(e,n))return;yh.set(n),i.uniformMatrix2fv(this.addr,!1,yh),Pe(e,n)}}function Ig(i,t){let e=this.cache,n=t.elements;if(n===void 0){if(Ie(e,t))return;i.uniformMatrix3fv(this.addr,!1,t),Pe(e,t)}else{if(Ie(e,n))return;xh.set(n),i.uniformMatrix3fv(this.addr,!1,xh),Pe(e,n)}}function Pg(i,t){let e=this.cache,n=t.elements;if(n===void 0){if(Ie(e,t))return;i.uniformMatrix4fv(this.addr,!1,t),Pe(e,t)}else{if(Ie(e,n))return;gh.set(n),i.uniformMatrix4fv(this.addr,!1,gh),Pe(e,n)}}function Lg(i,t){let e=this.cache;e[0]!==t&&(i.uniform1i(this.addr,t),e[0]=t)}function Dg(i,t){let e=this.cache;if(t.x!==void 0)(e[0]!==t.x||e[1]!==t.y)&&(i.uniform2i(this.addr,t.x,t.y),e[0]=t.x,e[1]=t.y);else{if(Ie(e,t))return;i.uniform2iv(this.addr,t),Pe(e,t)}}function Ug(i,t){let e=this.cache;if(t.x!==void 0)(e[0]!==t.x||e[1]!==t.y||e[2]!==t.z)&&(i.uniform3i(this.addr,t.x,t.y,t.z),e[0]=t.x,e[1]=t.y,e[2]=t.z);else{if(Ie(e,t))return;i.uniform3iv(this.addr,t),Pe(e,t)}}function Ng(i,t){let e=this.cache;if(t.x!==void 0)(e[0]!==t.x||e[1]!==t.y||e[2]!==t.z||e[3]!==t.w)&&(i.uniform4i(this.addr,t.x,t.y,t.z,t.w),e[0]=t.x,e[1]=t.y,e[2]=t.z,e[3]=t.w);else{if(Ie(e,t))return;i.uniform4iv(this.addr,t),Pe(e,t)}}function Fg(i,t){let e=this.cache;e[0]!==t&&(i.uniform1ui(this.addr,t),e[0]=t)}function Bg(i,t){let e=this.cache;if(t.x!==void 0)(e[0]!==t.x||e[1]!==t.y)&&(i.uniform2ui(this.addr,t.x,t.y),e[0]=t.x,e[1]=t.y);else{if(Ie(e,t))return;i.uniform2uiv(this.addr,t),Pe(e,t)}}function Og(i,t){let e=this.cache;if(t.x!==void 0)(e[0]!==t.x||e[1]!==t.y||e[2]!==t.z)&&(i.uniform3ui(this.addr,t.x,t.y,t.z),e[0]=t.x,e[1]=t.y,e[2]=t.z);else{if(Ie(e,t))return;i.uniform3uiv(this.addr,t),Pe(e,t)}}function zg(i,t){let e=this.cache;if(t.x!==void 0)(e[0]!==t.x||e[1]!==t.y||e[2]!==t.z||e[3]!==t.w)&&(i.uniform4ui(this.addr,t.x,t.y,t.z,t.w),e[0]=t.x,e[1]=t.y,e[2]=t.z,e[3]=t.w);else{if(Ie(e,t))return;i.uniform4uiv(this.addr,t),Pe(e,t)}}function kg(i,t,e){let n=this.cache,s=e.allocateTextureUnit();n[0]!==s&&(i.uniform1i(this.addr,s),n[0]=s);let r;this.type===i.SAMPLER_2D_SHADOW?(n0.compareFunction=e.isReversedDepthBuffer()?fl:dl,r=n0):r=Dh,e.setTexture2D(t||r,s)}function Hg(i,t,e){let n=this.cache,s=e.allocateTextureUnit();n[0]!==s&&(i.uniform1i(this.addr,s),n[0]=s),e.setTexture3D(t||Nh,s)}function Vg(i,t,e){let n=this.cache,s=e.allocateTextureUnit();n[0]!==s&&(i.uniform1i(this.addr,s),n[0]=s),e.setTextureCube(t||Fh,s)}function Gg(i,t,e){let n=this.cache,s=e.allocateTextureUnit();n[0]!==s&&(i.uniform1i(this.addr,s),n[0]=s),e.setTexture2DArray(t||Uh,s)}function Wg(i){switch(i){case 5126:return Eg;case 35664:return Tg;case 35665:return Ag;case 35666:return Rg;case 35674:return Cg;case 35675:return Ig;case 35676:return Pg;case 5124:case 35670:return Lg;case 35667:case 35671:return Dg;case 35668:case 35672:return Ug;case 35669:case 35673:return Ng;case 5125:return Fg;case 36294:return Bg;case 36295:return Og;case 36296:return zg;case 35678:case 36198:case 36298:case 36306:case 35682:return kg;case 35679:case 36299:case 36307:return Hg;case 35680:case 36300:case 36308:case 36293:return Vg;case 36289:case 36303:case 36311:case 36292:return Gg}}function Xg(i,t){i.uniform1fv(this.addr,t)}function qg(i,t){let e=Gs(t,this.size,2);i.uniform2fv(this.addr,e)}function Yg(i,t){let e=Gs(t,this.size,3);i.uniform3fv(this.addr,e)}function $g(i,t){let e=Gs(t,this.size,4);i.uniform4fv(this.addr,e)}function Zg(i,t){let e=Gs(t,this.size,4);i.uniformMatrix2fv(this.addr,!1,e)}function Jg(i,t){let e=Gs(t,this.size,9);i.uniformMatrix3fv(this.addr,!1,e)}function Kg(i,t){let e=Gs(t,this.size,16);i.uniformMatrix4fv(this.addr,!1,e)}function jg(i,t){i.uniform1iv(this.addr,t)}function Qg(i,t){i.uniform2iv(this.addr,t)}function t2(i,t){i.uniform3iv(this.addr,t)}function e2(i,t){i.uniform4iv(this.addr,t)}function n2(i,t){i.uniform1uiv(this.addr,t)}function i2(i,t){i.uniform2uiv(this.addr,t)}function s2(i,t){i.uniform3uiv(this.addr,t)}function r2(i,t){i.uniform4uiv(this.addr,t)}function o2(i,t,e){let n=this.cache,s=t.length,r=vl(e,s);Ie(n,r)||(i.uniform1iv(this.addr,r),Pe(n,r));let o;this.type===i.SAMPLER_2D_SHADOW?o=n0:o=Dh;for(let a=0;a!==s;++a)e.setTexture2D(t[a]||o,r[a])}function a2(i,t,e){let n=this.cache,s=t.length,r=vl(e,s);Ie(n,r)||(i.uniform1iv(this.addr,r),Pe(n,r));for(let o=0;o!==s;++o)e.setTexture3D(t[o]||Nh,r[o])}function l2(i,t,e){let n=this.cache,s=t.length,r=vl(e,s);Ie(n,r)||(i.uniform1iv(this.addr,r),Pe(n,r));for(let o=0;o!==s;++o)e.setTextureCube(t[o]||Fh,r[o])}function c2(i,t,e){let n=this.cache,s=t.length,r=vl(e,s);Ie(n,r)||(i.uniform1iv(this.addr,r),Pe(n,r));for(let o=0;o!==s;++o)e.setTexture2DArray(t[o]||Uh,r[o])}function u2(i){switch(i){case 5126:return Xg;case 35664:return qg;case 35665:return Yg;case 35666:return $g;case 35674:return Zg;case 35675:return Jg;case 35676:return Kg;case 5124:case 35670:return jg;case 35667:case 35671:return Qg;case 35668:case 35672:return t2;case 35669:case 35673:return e2;case 5125:return n2;case 36294:return i2;case 36295:return s2;case 36296:return r2;case 35678:case 36198:case 36298:case 36306:case 35682:return o2;case 35679:case 36299:case 36307:return a2;case 35680:case 36300:case 36308:case 36293:return l2;case 36289:case 36303:case 36311:case 36292:return c2}}var i0=class{constructor(t,e,n){this.id=t,this.addr=n,this.cache=[],this.type=e.type,this.setValue=Wg(e.type)}},s0=class{constructor(t,e,n){this.id=t,this.addr=n,this.cache=[],this.type=e.type,this.size=e.size,this.setValue=u2(e.type)}},r0=class{constructor(t){this.id=t,this.seq=[],this.map={}}setValue(t,e,n){let s=this.seq;for(let r=0,o=s.length;r!==o;++r){let a=s[r];a.setValue(t,e[a.id],n)}}},t0=/(\w+)(\])?(\[|\.)?/g;function _h(i,t){i.seq.push(t),i.map[t.id]=t}function h2(i,t,e){let n=i.name,s=n.length;for(t0.lastIndex=0;;){let r=t0.exec(n),o=t0.lastIndex,a=r[1],l=r[2]==="]",c=r[3];if(l&&(a=a|0),c===void 0||c==="["&&o+2===s){_h(e,c===void 0?new i0(a,i,t):new s0(a,i,t));break}else{let h=e.map[a];h===void 0&&(h=new r0(a),_h(e,h)),e=h}}}var Vs=class{constructor(t,e){this.seq=[],this.map={};let n=t.getProgramParameter(e,t.ACTIVE_UNIFORMS);for(let o=0;o<n;++o){let a=t.getActiveUniform(e,o),l=t.getUniformLocation(e,a.name);h2(a,l,this)}let s=[],r=[];for(let o of this.seq)o.type===t.SAMPLER_2D_SHADOW||o.type===t.SAMPLER_CUBE_SHADOW||o.type===t.SAMPLER_2D_ARRAY_SHADOW?s.push(o):r.push(o);s.length>0&&(this.seq=s.concat(r))}setValue(t,e,n,s){let r=this.map[e];r!==void 0&&r.setValue(t,n,s)}setOptional(t,e,n){let s=e[n];s!==void 0&&this.setValue(t,n,s)}static upload(t,e,n,s){for(let r=0,o=e.length;r!==o;++r){let a=e[r],l=n[a.id];l.needsUpdate!==!1&&a.setValue(t,l.value,s)}}static seqWithValue(t,e){let n=[];for(let s=0,r=t.length;s!==r;++s){let o=t[s];o.id in e&&n.push(o)}return n}};function vh(i,t,e){let n=i.createShader(t);return i.shaderSource(n,e),i.compileShader(n),n}var d2=37297,f2=0;function p2(i,t){let e=i.split(`
`),n=[],s=Math.max(t-6,0),r=Math.min(t+6,e.length);for(let o=s;o<r;o++){let a=o+1;n.push(`${a===t?">":" "} ${a}: ${e[o]}`)}return n.join(`
`)}var bh=new Kt;function m2(i){ie._getMatrix(bh,ie.workingColorSpace,i);let t=`mat3( ${bh.elements.map(e=>e.toFixed(4))} )`;switch(ie.getTransfer(i)){case fr:return[t,"LinearTransferOETF"];case he:return[t,"sRGBTransferOETF"];default:return Yt("WebGLProgram: Unsupported color space: ",i),[t,"LinearTransferOETF"]}}function Mh(i,t,e){let n=i.getShaderParameter(t,i.COMPILE_STATUS),r=(i.getShaderInfoLog(t)||"").trim();if(n&&r==="")return"";let o=/ERROR: 0:(\d+)/.exec(r);if(o){let a=parseInt(o[1]);return e.toUpperCase()+`

`+r+`

`+p2(i.getShaderSource(t),a)}else return r}function g2(i,t){let e=m2(t);return[`vec4 ${i}( vec4 value ) {`,`	return ${e[1]}( vec4( value.rgb * ${e[0]}, value.a ) );`,"}"].join(`
`)}var x2={[Ac]:"Linear",[Rc]:"Reinhard",[Cc]:"Cineon",[Ic]:"ACESFilmic",[Lc]:"AgX",[Dc]:"Neutral",[Pc]:"Custom"};function y2(i,t){let e=x2[t];return e===void 0?(Yt("WebGLProgram: Unsupported toneMapping:",t),"vec3 "+i+"( vec3 color ) { return LinearToneMapping( color ); }"):"vec3 "+i+"( vec3 color ) { return "+e+"ToneMapping( color ); }"}var ml=new I;function _2(){ie.getLuminanceCoefficients(ml);let i=ml.x.toFixed(4),t=ml.y.toFixed(4),e=ml.z.toFixed(4);return["float luminance( const in vec3 rgb ) {",`	const vec3 weights = vec3( ${i}, ${t}, ${e} );`,"	return dot( weights, rgb );","}"].join(`
`)}function v2(i){return[i.extensionClipCullDistance?"#extension GL_ANGLE_clip_cull_distance : require":"",i.extensionMultiDraw?"#extension GL_ANGLE_multi_draw : require":""].filter(ao).join(`
`)}function b2(i){let t=[];for(let e in i){let n=i[e];n!==!1&&t.push("#define "+e+" "+n)}return t.join(`
`)}function M2(i,t){let e={},n=i.getProgramParameter(t,i.ACTIVE_ATTRIBUTES);for(let s=0;s<n;s++){let r=i.getActiveAttrib(t,s),o=r.name,a=1;r.type===i.FLOAT_MAT2&&(a=2),r.type===i.FLOAT_MAT3&&(a=3),r.type===i.FLOAT_MAT4&&(a=4),e[o]={type:r.type,location:i.getAttribLocation(t,o),locationSize:a}}return e}function ao(i){return i!==""}function Sh(i,t){let e=t.numSpotLightShadows+t.numSpotLightMaps-t.numSpotLightShadowsWithMaps;return i.replace(/NUM_SUN_LIGHTS/g,t.numSunLights).replace(/NUM_DIR_LIGHTS/g,t.numDirLights).replace(/NUM_SPOT_LIGHTS/g,t.numSpotLights).replace(/NUM_SPOT_LIGHT_MAPS/g,t.numSpotLightMaps).replace(/NUM_SPOT_LIGHT_COORDS/g,e).replace(/NUM_RECT_AREA_LIGHTS/g,t.numRectAreaLights).replace(/NUM_POINT_LIGHTS/g,t.numPointLights).replace(/NUM_HEMI_LIGHTS/g,t.numHemiLights).replace(/NUM_SUN_LIGHT_SHADOWS/g,t.numSunLightShadows).replace(/NUM_DIR_LIGHT_SHADOWS/g,t.numDirLightShadows).replace(/NUM_SPOT_LIGHT_SHADOWS_WITH_MAPS/g,t.numSpotLightShadowsWithMaps).replace(/NUM_SPOT_LIGHT_SHADOWS/g,t.numSpotLightShadows).replace(/NUM_POINT_LIGHT_SHADOWS/g,t.numPointLightShadows)}function wh(i,t){return i.replace(/NUM_CLIPPING_PLANES/g,t.numClippingPlanes).replace(/UNION_CLIPPING_PLANES/g,t.numClippingPlanes-t.numClipIntersection)}var S2=/^[ \t]*#include +<([\w\d./]+)>/gm;function o0(i){return i.replace(S2,E2)}var w2=new Map;function E2(i,t){let e=Qt[t];if(e===void 0){let n=w2.get(t);if(n!==void 0)e=Qt[n],Yt('WebGLRenderer: Shader chunk "%s" has been deprecated. Use "%s" instead.',t,n);else throw new Error("THREE.WebGLProgram: Can not resolve #include <"+t+">")}return o0(e)}var T2=/#pragma unroll_loop_start\s+for\s*\(\s*int\s+i\s*=\s*(\d+)\s*;\s*i\s*<\s*(\d+)\s*;\s*i\s*\+\+\s*\)\s*{([\s\S]+?)}\s+#pragma unroll_loop_end/g;function Eh(i){return i.replace(T2,A2)}function A2(i,t,e,n){let s="";for(let r=parseInt(t);r<parseInt(e);r++)s+=n.replace(/\[\s*i\s*\]/g,"[ "+r+" ]").replace(/UNROLLED_LOOP_INDEX/g,r);return s}function Th(i){let t=`precision ${i.precision} float;
	precision ${i.precision} int;
	precision ${i.precision} sampler2D;
	precision ${i.precision} samplerCube;
	precision ${i.precision} sampler3D;
	precision ${i.precision} sampler2DArray;
	precision ${i.precision} sampler2DShadow;
	precision ${i.precision} samplerCubeShadow;
	precision ${i.precision} sampler2DArrayShadow;
	precision ${i.precision} isampler2D;
	precision ${i.precision} isampler3D;
	precision ${i.precision} isamplerCube;
	precision ${i.precision} isampler2DArray;
	precision ${i.precision} usampler2D;
	precision ${i.precision} usampler3D;
	precision ${i.precision} usamplerCube;
	precision ${i.precision} usampler2DArray;
	`;return i.precision==="highp"?t+=`
#define HIGH_PRECISION`:i.precision==="mediump"?t+=`
#define MEDIUM_PRECISION`:i.precision==="lowp"&&(t+=`
#define LOW_PRECISION`),t}var R2={[qr]:"SHADOWMAP_TYPE_PCF",[Ns]:"SHADOWMAP_TYPE_VSM"};function C2(i){return R2[i.shadowMapType]||"SHADOWMAP_TYPE_BASIC"}var I2={[Mi]:"ENVMAP_TYPE_CUBE",[ki]:"ENVMAP_TYPE_CUBE",[Zr]:"ENVMAP_TYPE_CUBE_UV"};function P2(i){return i.envMap===!1?"ENVMAP_TYPE_CUBE":I2[i.envMapMode]||"ENVMAP_TYPE_CUBE"}var L2={[ki]:"ENVMAP_MODE_REFRACTION"};function D2(i){return i.envMap===!1?"ENVMAP_MODE_REFLECTION":L2[i.envMapMode]||"ENVMAP_MODE_REFLECTION"}var U2={[Aa]:"ENVMAP_BLENDING_MULTIPLY",[ku]:"ENVMAP_BLENDING_MIX",[Hu]:"ENVMAP_BLENDING_ADD"};function N2(i){return i.envMap===!1?"ENVMAP_BLENDING_NONE":U2[i.combine]||"ENVMAP_BLENDING_NONE"}function F2(i){let t=i.envMapCubeUVHeight;if(t===null)return null;let e=Math.log2(t)-2,n=1/t;return{texelWidth:1/(3*Math.max(Math.pow(2,e),112)),texelHeight:n,maxMip:e}}function B2(i,t,e,n){let s=i.getContext(),r=e.defines,o=e.vertexShader,a=e.fragmentShader,l=C2(e),c=P2(e),d=D2(e),h=N2(e),u=F2(e),f=v2(e),m=b2(r),y=s.createProgram(),g,p,M=e.glslVersion?"#version "+e.glslVersion+`
`:"";e.isRawShaderMaterial?(g=["#define SHADER_TYPE "+e.shaderType,"#define SHADER_NAME "+e.shaderName,m].filter(ao).join(`
`),g.length>0&&(g+=`
`),p=["#define SHADER_TYPE "+e.shaderType,"#define SHADER_NAME "+e.shaderName,m].filter(ao).join(`
`),p.length>0&&(p+=`
`)):(g=[Th(e),"#define SHADER_TYPE "+e.shaderType,"#define SHADER_NAME "+e.shaderName,m,e.extensionClipCullDistance?"#define USE_CLIP_DISTANCE":"",e.batching?"#define USE_BATCHING":"",e.batchingColor?"#define USE_BATCHING_COLOR":"",e.instancing?"#define USE_INSTANCING":"",e.instancingColor?"#define USE_INSTANCING_COLOR":"",e.instancingMorph?"#define USE_INSTANCING_MORPH":"",e.useFog&&e.fog?"#define USE_FOG":"",e.useFog&&e.fogExp2?"#define FOG_EXP2":"",e.map?"#define USE_MAP":"",e.envMap?"#define USE_ENVMAP":"",e.envMap?"#define "+d:"",e.lightMap?"#define USE_LIGHTMAP":"",e.aoMap?"#define USE_AOMAP":"",e.bumpMap?"#define USE_BUMPMAP":"",e.normalMap?"#define USE_NORMALMAP":"",e.normalMapObjectSpace?"#define USE_NORMALMAP_OBJECTSPACE":"",e.normalMapTangentSpace?"#define USE_NORMALMAP_TANGENTSPACE":"",e.displacementMap?"#define USE_DISPLACEMENTMAP":"",e.emissiveMap?"#define USE_EMISSIVEMAP":"",e.anisotropy?"#define USE_ANISOTROPY":"",e.anisotropyMap?"#define USE_ANISOTROPYMAP":"",e.clearcoatMap?"#define USE_CLEARCOATMAP":"",e.clearcoatRoughnessMap?"#define USE_CLEARCOAT_ROUGHNESSMAP":"",e.clearcoatNormalMap?"#define USE_CLEARCOAT_NORMALMAP":"",e.iridescenceMap?"#define USE_IRIDESCENCEMAP":"",e.iridescenceThicknessMap?"#define USE_IRIDESCENCE_THICKNESSMAP":"",e.specularMap?"#define USE_SPECULARMAP":"",e.specularColorMap?"#define USE_SPECULAR_COLORMAP":"",e.specularIntensityMap?"#define USE_SPECULAR_INTENSITYMAP":"",e.roughnessMap?"#define USE_ROUGHNESSMAP":"",e.metalnessMap?"#define USE_METALNESSMAP":"",e.alphaMap?"#define USE_ALPHAMAP":"",e.alphaHash?"#define USE_ALPHAHASH":"",e.transmission?"#define USE_TRANSMISSION":"",e.transmissionMap?"#define USE_TRANSMISSIONMAP":"",e.thicknessMap?"#define USE_THICKNESSMAP":"",e.sheenColorMap?"#define USE_SHEEN_COLORMAP":"",e.sheenRoughnessMap?"#define USE_SHEEN_ROUGHNESSMAP":"",e.mapUv?"#define MAP_UV "+e.mapUv:"",e.alphaMapUv?"#define ALPHAMAP_UV "+e.alphaMapUv:"",e.lightMapUv?"#define LIGHTMAP_UV "+e.lightMapUv:"",e.aoMapUv?"#define AOMAP_UV "+e.aoMapUv:"",e.emissiveMapUv?"#define EMISSIVEMAP_UV "+e.emissiveMapUv:"",e.bumpMapUv?"#define BUMPMAP_UV "+e.bumpMapUv:"",e.normalMapUv?"#define NORMALMAP_UV "+e.normalMapUv:"",e.displacementMapUv?"#define DISPLACEMENTMAP_UV "+e.displacementMapUv:"",e.metalnessMapUv?"#define METALNESSMAP_UV "+e.metalnessMapUv:"",e.roughnessMapUv?"#define ROUGHNESSMAP_UV "+e.roughnessMapUv:"",e.anisotropyMapUv?"#define ANISOTROPYMAP_UV "+e.anisotropyMapUv:"",e.clearcoatMapUv?"#define CLEARCOATMAP_UV "+e.clearcoatMapUv:"",e.clearcoatNormalMapUv?"#define CLEARCOAT_NORMALMAP_UV "+e.clearcoatNormalMapUv:"",e.clearcoatRoughnessMapUv?"#define CLEARCOAT_ROUGHNESSMAP_UV "+e.clearcoatRoughnessMapUv:"",e.iridescenceMapUv?"#define IRIDESCENCEMAP_UV "+e.iridescenceMapUv:"",e.iridescenceThicknessMapUv?"#define IRIDESCENCE_THICKNESSMAP_UV "+e.iridescenceThicknessMapUv:"",e.sheenColorMapUv?"#define SHEEN_COLORMAP_UV "+e.sheenColorMapUv:"",e.sheenRoughnessMapUv?"#define SHEEN_ROUGHNESSMAP_UV "+e.sheenRoughnessMapUv:"",e.specularMapUv?"#define SPECULARMAP_UV "+e.specularMapUv:"",e.specularColorMapUv?"#define SPECULAR_COLORMAP_UV "+e.specularColorMapUv:"",e.specularIntensityMapUv?"#define SPECULAR_INTENSITYMAP_UV "+e.specularIntensityMapUv:"",e.transmissionMapUv?"#define TRANSMISSIONMAP_UV "+e.transmissionMapUv:"",e.thicknessMapUv?"#define THICKNESSMAP_UV "+e.thicknessMapUv:"",e.vertexTangents&&e.flatShading===!1?"#define USE_TANGENT":"",e.vertexNormals?"#define HAS_NORMAL":"",e.vertexColors?"#define USE_COLOR":"",e.vertexAlphas?"#define USE_COLOR_ALPHA":"",e.vertexUv1s?"#define USE_UV1":"",e.vertexUv2s?"#define USE_UV2":"",e.vertexUv3s?"#define USE_UV3":"",e.pointsUvs?"#define USE_POINTS_UV":"",e.flatShading?"#define FLAT_SHADED":"",e.skinning?"#define USE_SKINNING":"",e.morphTargets?"#define USE_MORPHTARGETS":"",e.morphNormals&&e.flatShading===!1?"#define USE_MORPHNORMALS":"",e.morphColors?"#define USE_MORPHCOLORS":"",e.morphTargetsCount>0?"#define MORPHTARGETS_TEXTURE_STRIDE "+e.morphTextureStride:"",e.morphTargetsCount>0?"#define MORPHTARGETS_COUNT "+e.morphTargetsCount:"",e.doubleSided?"#define DOUBLE_SIDED":"",e.flipSided?"#define FLIP_SIDED":"",e.shadowMapEnabled?"#define USE_SHADOWMAP":"",e.shadowMapEnabled?"#define "+l:"",e.sizeAttenuation?"#define USE_SIZEATTENUATION":"",e.numLightProbes>0?"#define USE_LIGHT_PROBES":"",e.logarithmicDepthBuffer?"#define USE_LOGARITHMIC_DEPTH_BUFFER":"",e.reversedDepthBuffer?"#define USE_REVERSED_DEPTH_BUFFER":"","uniform mat4 modelMatrix;","uniform mat4 modelViewMatrix;","uniform mat4 projectionMatrix;","uniform mat4 viewMatrix;","uniform mat3 normalMatrix;","uniform vec3 cameraPosition;","uniform bool isOrthographic;","#ifdef USE_INSTANCING","	attribute mat4 instanceMatrix;","#endif","#ifdef USE_INSTANCING_COLOR","	attribute vec3 instanceColor;","#endif","#ifdef USE_INSTANCING_MORPH","	uniform sampler2D morphTexture;","#endif","attribute vec3 position;","attribute vec3 normal;","attribute vec2 uv;","#ifdef USE_UV1","	attribute vec2 uv1;","#endif","#ifdef USE_UV2","	attribute vec2 uv2;","#endif","#ifdef USE_UV3","	attribute vec2 uv3;","#endif","#ifdef USE_TANGENT","	attribute vec4 tangent;","#endif","#if defined( USE_COLOR_ALPHA )","	attribute vec4 color;","#elif defined( USE_COLOR )","	attribute vec3 color;","#endif","#ifdef USE_SKINNING","	attribute vec4 skinIndex;","	attribute vec4 skinWeight;","#endif",`
`].filter(ao).join(`
`),p=[Th(e),"#define SHADER_TYPE "+e.shaderType,"#define SHADER_NAME "+e.shaderName,m,e.useFog&&e.fog?"#define USE_FOG":"",e.useFog&&e.fogExp2?"#define FOG_EXP2":"",e.alphaToCoverage?"#define ALPHA_TO_COVERAGE":"",e.map?"#define USE_MAP":"",e.matcap?"#define USE_MATCAP":"",e.envMap?"#define USE_ENVMAP":"",e.envMap?"#define "+c:"",e.envMap?"#define "+d:"",e.envMap?"#define "+h:"",u?"#define CUBEUV_TEXEL_WIDTH "+u.texelWidth:"",u?"#define CUBEUV_TEXEL_HEIGHT "+u.texelHeight:"",u?"#define CUBEUV_MAX_MIP "+u.maxMip+".0":"",e.lightMap?"#define USE_LIGHTMAP":"",e.aoMap?"#define USE_AOMAP":"",e.bumpMap?"#define USE_BUMPMAP":"",e.normalMap?"#define USE_NORMALMAP":"",e.normalMapObjectSpace?"#define USE_NORMALMAP_OBJECTSPACE":"",e.normalMapTangentSpace?"#define USE_NORMALMAP_TANGENTSPACE":"",e.packedNormalMap?"#define USE_PACKED_NORMALMAP":"",e.emissiveMap?"#define USE_EMISSIVEMAP":"",e.anisotropy?"#define USE_ANISOTROPY":"",e.anisotropyMap?"#define USE_ANISOTROPYMAP":"",e.clearcoat?"#define USE_CLEARCOAT":"",e.clearcoatMap?"#define USE_CLEARCOATMAP":"",e.clearcoatRoughnessMap?"#define USE_CLEARCOAT_ROUGHNESSMAP":"",e.clearcoatNormalMap?"#define USE_CLEARCOAT_NORMALMAP":"",e.dispersion?"#define USE_DISPERSION":"",e.retroreflection?"#define USE_RETROREFLECTION":"",e.iridescence?"#define USE_IRIDESCENCE":"",e.iridescenceMap?"#define USE_IRIDESCENCEMAP":"",e.iridescenceThicknessMap?"#define USE_IRIDESCENCE_THICKNESSMAP":"",e.specularMap?"#define USE_SPECULARMAP":"",e.specularColorMap?"#define USE_SPECULAR_COLORMAP":"",e.specularIntensityMap?"#define USE_SPECULAR_INTENSITYMAP":"",e.roughnessMap?"#define USE_ROUGHNESSMAP":"",e.metalnessMap?"#define USE_METALNESSMAP":"",e.alphaMap?"#define USE_ALPHAMAP":"",e.alphaTest?"#define USE_ALPHATEST":"",e.alphaHash?"#define USE_ALPHAHASH":"",e.sheen?"#define USE_SHEEN":"",e.sheenColorMap?"#define USE_SHEEN_COLORMAP":"",e.sheenRoughnessMap?"#define USE_SHEEN_ROUGHNESSMAP":"",e.transmission?"#define USE_TRANSMISSION":"",e.transmissionMap?"#define USE_TRANSMISSIONMAP":"",e.thicknessMap?"#define USE_THICKNESSMAP":"",e.vertexTangents&&e.flatShading===!1?"#define USE_TANGENT":"",e.vertexColors||e.instancingColor?"#define USE_COLOR":"",e.vertexAlphas||e.batchingColor?"#define USE_COLOR_ALPHA":"",e.vertexUv1s?"#define USE_UV1":"",e.vertexUv2s?"#define USE_UV2":"",e.vertexUv3s?"#define USE_UV3":"",e.pointsUvs?"#define USE_POINTS_UV":"",e.gradientMap?"#define USE_GRADIENTMAP":"",e.flatShading?"#define FLAT_SHADED":"",e.doubleSided?"#define DOUBLE_SIDED":"",e.flipSided?"#define FLIP_SIDED":"",e.shadowMapEnabled?"#define USE_SHADOWMAP":"",e.shadowMapEnabled?"#define "+l:"",e.premultipliedAlpha?"#define PREMULTIPLIED_ALPHA":"",e.numLightProbes>0?"#define USE_LIGHT_PROBES":"",e.numLightProbeGrids>0?"#define USE_LIGHT_PROBES_GRID":"",e.decodeVideoTexture?"#define DECODE_VIDEO_TEXTURE":"",e.decodeVideoTextureEmissive?"#define DECODE_VIDEO_TEXTURE_EMISSIVE":"",e.logarithmicDepthBuffer?"#define USE_LOGARITHMIC_DEPTH_BUFFER":"",e.reversedDepthBuffer?"#define USE_REVERSED_DEPTH_BUFFER":"","uniform mat4 viewMatrix;","uniform vec3 cameraPosition;","uniform bool isOrthographic;",e.toneMapping!==Mn?"#define TONE_MAPPING":"",e.toneMapping!==Mn?Qt.tonemapping_pars_fragment:"",e.toneMapping!==Mn?y2("toneMapping",e.toneMapping):"",e.dithering?"#define DITHERING":"",e.opaque?"#define OPAQUE":"",Qt.colorspace_pars_fragment,g2("linearToOutputTexel",e.outputColorSpace),_2(),e.useDepthPacking?"#define DEPTH_PACKING "+e.depthPacking:"",`
`].filter(ao).join(`
`)),o=o0(o),o=Sh(o,e),o=wh(o,e),a=o0(a),a=Sh(a,e),a=wh(a,e),o=Eh(o),a=Eh(a),e.isRawShaderMaterial!==!0&&(M=`#version 300 es
`,g=[f,"#define attribute in","#define varying out","#define texture2D texture"].join(`
`)+`
`+g,p=["#define varying in",e.glslVersion===Gc?"":"layout(location = 0) out highp vec4 pc_fragColor;",e.glslVersion===Gc?"":"#define gl_FragColor pc_fragColor","#define gl_FragDepthEXT gl_FragDepth","#define texture2D texture","#define textureCube texture","#define texture2DProj textureProj","#define texture2DLodEXT textureLod","#define texture2DProjLodEXT textureProjLod","#define textureCubeLodEXT textureLod","#define texture2DGradEXT textureGrad","#define texture2DProjGradEXT textureProjGrad","#define textureCubeGradEXT textureGrad"].join(`
`)+`
`+p);let E=M+g+o,x=M+p+a,_=vh(s,s.VERTEX_SHADER,E),S=vh(s,s.FRAGMENT_SHADER,x);s.attachShader(y,_),s.attachShader(y,S),e.index0AttributeName!==void 0?s.bindAttribLocation(y,0,e.index0AttributeName):e.hasPositionAttribute===!0&&s.bindAttribLocation(y,0,"position"),s.linkProgram(y);function A(N){if(i.debug.checkShaderErrors){let F=s.getProgramInfoLog(y)||"",z=s.getShaderInfoLog(_)||"",L=s.getShaderInfoLog(S)||"",V=F.trim(),$=z.trim(),J=L.trim(),rt=!0,k=!0;if(s.getProgramParameter(y,s.LINK_STATUS)===!1)if(rt=!1,typeof i.debug.onShaderError=="function")i.debug.onShaderError(s,y,_,S);else{let Z=Mh(s,_,"vertex"),U=Mh(s,S,"fragment");$t("WebGLProgram: Shader Error "+s.getError()+" - VALIDATE_STATUS "+s.getProgramParameter(y,s.VALIDATE_STATUS)+`

Material Name: `+N.name+`
Material Type: `+N.type+`

Program Info Log: `+V+`
`+Z+`
`+U)}else V!==""?Yt("WebGLProgram: Program Info Log:",V):($===""||J==="")&&(k=!1);k&&(N.diagnostics={runnable:rt,programLog:V,vertexShader:{log:$,prefix:g},fragmentShader:{log:J,prefix:p}})}s.deleteShader(_),s.deleteShader(S),b=new Vs(s,y),T=M2(s,y)}let b;this.getUniforms=function(){return b===void 0&&A(this),b};let T;this.getAttributes=function(){return T===void 0&&A(this),T};let C=e.rendererExtensionParallelShaderCompile===!1;return this.isReady=function(){return C===!1&&(C=s.getProgramParameter(y,d2)),C},this.destroy=function(){n.releaseStatesOfProgram(this),s.deleteProgram(y),this.program=void 0},this.type=e.shaderType,this.name=e.shaderName,this.id=f2++,this.cacheKey=t,this.usedTimes=1,this.program=y,this.vertexShader=_,this.fragmentShader=S,this}var O2=0,a0=class{constructor(){this.shaderCache=new Map,this.materialCache=new Map}update(t,e,n){let s=this._getShaderCacheForMaterial(t);return s.has(e)===!1&&(s.add(e),e.usedTimes++),s.has(n)===!1&&(s.add(n),n.usedTimes++),this}remove(t){let e=this.materialCache.get(t);for(let n of e)n.usedTimes--,n.usedTimes===0&&this.shaderCache.delete(n.code);return this.materialCache.delete(t),this}getVertexShaderStage(t){return this._getShaderStage(t.vertexShader)}getFragmentShaderStage(t){return this._getShaderStage(t.fragmentShader)}dispose(){this.shaderCache.clear(),this.materialCache.clear()}_getShaderCacheForMaterial(t){let e=this.materialCache,n=e.get(t);return n===void 0&&(n=new Set,e.set(t,n)),n}_getShaderStage(t){let e=this.shaderCache,n=e.get(t);return n===void 0&&(n=new l0(t),e.set(t,n)),n}},l0=class{constructor(t){this.id=O2++,this.code=t,this.usedTimes=0}};function z2(i){return i===wi||i===eo||i===no}function k2(i,t,e,n,s,r){let o=new gr,a=new a0,l=new Set,c=[],d=new Map,h=n.logarithmicDepthBuffer,u=n.precision,f={MeshDepthMaterial:"depth",MeshDistanceMaterial:"distance",MeshNormalMaterial:"normal",MeshBasicMaterial:"basic",MeshLambertMaterial:"lambert",MeshPhongMaterial:"phong",MeshToonMaterial:"toon",MeshStandardMaterial:"physical",MeshPhysicalMaterial:"physical",MeshMatcapMaterial:"matcap",LineBasicMaterial:"basic",LineDashedMaterial:"dashed",PointsMaterial:"points",ShadowMaterial:"shadow",SpriteMaterial:"sprite"};function m(b){return l.add(b),b===0?"uv":`uv${b}`}function y(b,T,C,N,F,z){let L=N.fog,V=F.geometry,$=b.isMeshStandardMaterial||b.isMeshLambertMaterial||b.isMeshPhongMaterial?N.environment:null,J=b.isMeshStandardMaterial||b.isMeshLambertMaterial&&!b.envMap||b.isMeshPhongMaterial&&!b.envMap,rt=t.get(b.envMap||$,J),k=rt&&rt.mapping===Zr?rt.image.height:null,Z=f[b.type];b.precision!==null&&(u=n.getMaxPrecision(b.precision),u!==b.precision&&Yt("WebGLProgram.getParameters:",b.precision,"not supported, using",u,"instead."));let U=V.morphAttributes.position||V.morphAttributes.normal||V.morphAttributes.color,st=U!==void 0?U.length:0,ot=0;V.morphAttributes.position!==void 0&&(ot=1),V.morphAttributes.normal!==void 0&&(ot=2),V.morphAttributes.color!==void 0&&(ot=3);let lt,It,bt,q;if(Z){let ye=Qe[Z];lt=ye.vertexShader,It=ye.fragmentShader}else{lt=b.vertexShader,It=b.fragmentShader;let ye=a.getVertexShaderStage(b),ce=a.getFragmentShaderStage(b);a.update(b,ye,ce),bt=ye.id,q=ce.id}let Y=i.getRenderTarget(),ct=i.state.buffers.depth.getReversed(),mt=F.isInstancedMesh===!0,et=F.isBatchedMesh===!0,_t=!!b.map,Ht=!!b.matcap,G=!!rt,it=!!b.aoMap,ut=!!b.lightMap,ht=!!b.bumpMap&&b.wireframe===!1,dt=!!b.normalMap,At=!!b.displacementMap,St=!!b.emissiveMap,Ft=!!b.metalnessMap,Vt=!!b.roughnessMap,D=b.anisotropy>0,Gt=b.clearcoat>0,qt=b.dispersion>0,R=b.retroreflectivity>0,v=b.iridescence>0,P=b.sheen>0,H=b.transmission>0,K=D&&!!b.anisotropyMap,ft=Gt&&!!b.clearcoatMap,gt=Gt&&!!b.clearcoatNormalMap,Q=Gt&&!!b.clearcoatRoughnessMap,tt=v&&!!b.iridescenceMap,yt=v&&!!b.iridescenceThicknessMap,Ut=P&&!!b.sheenColorMap,vt=P&&!!b.sheenRoughnessMap,xt=!!b.specularMap,Pt=!!b.specularColorMap,Nt=!!b.specularIntensityMap,Zt=H&&!!b.transmissionMap,O=H&&!!b.thicknessMap,Mt=!!b.gradientMap,nt=!!b.alphaMap,Et=b.alphaTest>0,Ct=!!b.alphaHash,pt=!!b.extensions,Wt=Mn;b.toneMapped&&(Y===null||Y.isXRRenderTarget===!0)&&(Wt=i.toneMapping);let zt={shaderID:Z,shaderType:b.type,shaderName:b.name,vertexShader:lt,fragmentShader:It,defines:b.defines,customVertexShaderID:bt,customFragmentShaderID:q,isRawShaderMaterial:b.isRawShaderMaterial===!0,glslVersion:b.glslVersion,precision:u,batching:et,batchingColor:et&&F._colorsTexture!==null,instancing:mt,instancingColor:mt&&F.instanceColor!==null,instancingMorph:mt&&F.morphTexture!==null,outputColorSpace:Y===null?i.outputColorSpace:Y.isXRRenderTarget===!0?Y.texture.colorSpace:ie.workingColorSpace,alphaToCoverage:!!b.alphaToCoverage,map:_t,matcap:Ht,envMap:G,envMapMode:G&&rt.mapping,envMapCubeUVHeight:k,aoMap:it,lightMap:ut,bumpMap:ht,normalMap:dt,displacementMap:At,emissiveMap:St,normalMapObjectSpace:dt&&b.normalMapType===Wu,normalMapTangentSpace:dt&&b.normalMapType===io,packedNormalMap:dt&&b.normalMapType===io&&z2(b.normalMap.format),metalnessMap:Ft,roughnessMap:Vt,anisotropy:D,anisotropyMap:K,clearcoat:Gt,clearcoatMap:ft,clearcoatNormalMap:gt,clearcoatRoughnessMap:Q,dispersion:qt,retroreflection:R,iridescence:v,iridescenceMap:tt,iridescenceThicknessMap:yt,sheen:P,sheenColorMap:Ut,sheenRoughnessMap:vt,specularMap:xt,specularColorMap:Pt,specularIntensityMap:Nt,transmission:H,transmissionMap:Zt,thicknessMap:O,gradientMap:Mt,opaque:b.transparent===!1&&b.blending===Hn&&b.alphaToCoverage===!1,alphaMap:nt,alphaTest:Et,alphaHash:Ct,combine:b.combine,mapUv:_t&&m(b.map.channel),aoMapUv:it&&m(b.aoMap.channel),lightMapUv:ut&&m(b.lightMap.channel),bumpMapUv:ht&&m(b.bumpMap.channel),normalMapUv:dt&&m(b.normalMap.channel),displacementMapUv:At&&m(b.displacementMap.channel),emissiveMapUv:St&&m(b.emissiveMap.channel),metalnessMapUv:Ft&&m(b.metalnessMap.channel),roughnessMapUv:Vt&&m(b.roughnessMap.channel),anisotropyMapUv:K&&m(b.anisotropyMap.channel),clearcoatMapUv:ft&&m(b.clearcoatMap.channel),clearcoatNormalMapUv:gt&&m(b.clearcoatNormalMap.channel),clearcoatRoughnessMapUv:Q&&m(b.clearcoatRoughnessMap.channel),iridescenceMapUv:tt&&m(b.iridescenceMap.channel),iridescenceThicknessMapUv:yt&&m(b.iridescenceThicknessMap.channel),sheenColorMapUv:Ut&&m(b.sheenColorMap.channel),sheenRoughnessMapUv:vt&&m(b.sheenRoughnessMap.channel),specularMapUv:xt&&m(b.specularMap.channel),specularColorMapUv:Pt&&m(b.specularColorMap.channel),specularIntensityMapUv:Nt&&m(b.specularIntensityMap.channel),transmissionMapUv:Zt&&m(b.transmissionMap.channel),thicknessMapUv:O&&m(b.thicknessMap.channel),alphaMapUv:nt&&m(b.alphaMap.channel),vertexTangents:!!V.attributes.tangent&&(dt||D),vertexNormals:!!V.attributes.normal,vertexColors:b.vertexColors,vertexAlphas:b.vertexColors===!0&&!!V.attributes.color&&V.attributes.color.itemSize===4,pointsUvs:F.isPoints===!0&&!!V.attributes.uv&&(_t||nt),fog:!!L,useFog:b.fog===!0,fogExp2:!!L&&L.isFogExp2,flatShading:b.wireframe===!1&&(b.flatShading===!0||V.attributes.normal===void 0&&dt===!1&&(b.isMeshLambertMaterial||b.isMeshPhongMaterial||b.isMeshStandardMaterial||b.isMeshPhysicalMaterial)),sizeAttenuation:b.sizeAttenuation===!0,logarithmicDepthBuffer:h,reversedDepthBuffer:ct,skinning:F.isSkinnedMesh===!0,hasPositionAttribute:V.attributes.position!==void 0,morphTargets:V.morphAttributes.position!==void 0,morphNormals:V.morphAttributes.normal!==void 0,morphColors:V.morphAttributes.color!==void 0,morphTargetsCount:st,morphTextureStride:ot,numSunLights:T.sun.length,numDirLights:T.directional.length,numPointLights:T.point.length,numSpotLights:T.spot.length,numSpotLightMaps:T.spotLightMap.length,numRectAreaLights:T.rectArea.length,numHemiLights:T.hemi.length,numSunLightShadows:T.sunShadowMap.length,numDirLightShadows:T.directionalShadowMap.length,numPointLightShadows:T.pointShadowMap.length,numSpotLightShadows:T.spotShadowMap.length,numSpotLightShadowsWithMaps:T.numSpotLightShadowsWithMaps,numLightProbes:T.numLightProbes,numLightProbeGrids:z.length,numClippingPlanes:r.numPlanes,numClipIntersection:r.numIntersection,dithering:b.dithering,shadowMapEnabled:i.shadowMap.enabled&&C.length>0,shadowMapType:i.shadowMap.type,toneMapping:Wt,decodeVideoTexture:_t&&b.map.isVideoTexture===!0&&ie.getTransfer(b.map.colorSpace)===he,decodeVideoTextureEmissive:St&&b.emissiveMap.isVideoTexture===!0&&ie.getTransfer(b.emissiveMap.colorSpace)===he,premultipliedAlpha:b.premultipliedAlpha,doubleSided:b.side===qe,flipSided:b.side===je,useDepthPacking:b.depthPacking>=0,depthPacking:b.depthPacking||0,index0AttributeName:b.index0AttributeName,extensionClipCullDistance:pt&&b.extensions.clipCullDistance===!0&&e.has("WEBGL_clip_cull_distance"),extensionMultiDraw:(pt&&b.extensions.multiDraw===!0||et)&&e.has("WEBGL_multi_draw"),rendererExtensionParallelShaderCompile:e.has("KHR_parallel_shader_compile"),customProgramCacheKey:b.customProgramCacheKey()};return zt.vertexUv1s=l.has(1),zt.vertexUv2s=l.has(2),zt.vertexUv3s=l.has(3),l.clear(),zt}function g(b){let T=[];if(b.shaderID?T.push(b.shaderID):(T.push(b.customVertexShaderID),T.push(b.customFragmentShaderID)),b.defines!==void 0)for(let C in b.defines)T.push(C),T.push(b.defines[C]);return b.isRawShaderMaterial===!1&&(p(T,b),M(T,b),T.push(i.outputColorSpace)),T.push(b.customProgramCacheKey),T.join()}function p(b,T){b.push(T.precision),b.push(T.outputColorSpace),b.push(T.envMapMode),b.push(T.envMapCubeUVHeight),b.push(T.mapUv),b.push(T.alphaMapUv),b.push(T.lightMapUv),b.push(T.aoMapUv),b.push(T.bumpMapUv),b.push(T.normalMapUv),b.push(T.displacementMapUv),b.push(T.emissiveMapUv),b.push(T.metalnessMapUv),b.push(T.roughnessMapUv),b.push(T.anisotropyMapUv),b.push(T.clearcoatMapUv),b.push(T.clearcoatNormalMapUv),b.push(T.clearcoatRoughnessMapUv),b.push(T.iridescenceMapUv),b.push(T.iridescenceThicknessMapUv),b.push(T.sheenColorMapUv),b.push(T.sheenRoughnessMapUv),b.push(T.specularMapUv),b.push(T.specularColorMapUv),b.push(T.specularIntensityMapUv),b.push(T.transmissionMapUv),b.push(T.thicknessMapUv),b.push(T.combine),b.push(T.fogExp2),b.push(T.sizeAttenuation),b.push(T.morphTargetsCount),b.push(T.morphAttributeCount),b.push(T.numSunLights),b.push(T.numDirLights),b.push(T.numPointLights),b.push(T.numSpotLights),b.push(T.numSpotLightMaps),b.push(T.numHemiLights),b.push(T.numRectAreaLights),b.push(T.numSunLightShadows),b.push(T.numDirLightShadows),b.push(T.numPointLightShadows),b.push(T.numSpotLightShadows),b.push(T.numSpotLightShadowsWithMaps),b.push(T.numLightProbes),b.push(T.shadowMapType),b.push(T.toneMapping),b.push(T.numClippingPlanes),b.push(T.numClipIntersection),b.push(T.depthPacking)}function M(b,T){o.disableAll(),T.instancing&&o.enable(0),T.instancingColor&&o.enable(1),T.instancingMorph&&o.enable(2),T.matcap&&o.enable(3),T.envMap&&o.enable(4),T.normalMapObjectSpace&&o.enable(5),T.normalMapTangentSpace&&o.enable(6),T.clearcoat&&o.enable(7),T.iridescence&&o.enable(8),T.alphaTest&&o.enable(9),T.vertexColors&&o.enable(10),T.vertexAlphas&&o.enable(11),T.vertexUv1s&&o.enable(12),T.vertexUv2s&&o.enable(13),T.vertexUv3s&&o.enable(14),T.vertexTangents&&o.enable(15),T.anisotropy&&o.enable(16),T.alphaHash&&o.enable(17),T.batching&&o.enable(18),T.dispersion&&o.enable(19),T.retroreflection&&o.enable(24),T.batchingColor&&o.enable(20),T.gradientMap&&o.enable(21),T.packedNormalMap&&o.enable(22),T.vertexNormals&&o.enable(23),b.push(o.mask),o.disableAll(),T.fog&&o.enable(0),T.useFog&&o.enable(1),T.flatShading&&o.enable(2),T.logarithmicDepthBuffer&&o.enable(3),T.reversedDepthBuffer&&o.enable(4),T.skinning&&o.enable(5),T.morphTargets&&o.enable(6),T.morphNormals&&o.enable(7),T.morphColors&&o.enable(8),T.premultipliedAlpha&&o.enable(9),T.shadowMapEnabled&&o.enable(10),T.doubleSided&&o.enable(11),T.flipSided&&o.enable(12),T.useDepthPacking&&o.enable(13),T.dithering&&o.enable(14),T.transmission&&o.enable(15),T.sheen&&o.enable(16),T.opaque&&o.enable(17),T.pointsUvs&&o.enable(18),T.decodeVideoTexture&&o.enable(19),T.decodeVideoTextureEmissive&&o.enable(20),T.alphaToCoverage&&o.enable(21),T.numLightProbeGrids>0&&o.enable(22),T.hasPositionAttribute&&o.enable(23),b.push(o.mask)}function E(b){let T=f[b.type],C;if(T){let N=Qe[T];C=Ei.clone(N.uniforms)}else C=b.uniforms;return C}function x(b,T){let C=d.get(T);return C!==void 0?++C.usedTimes:(C=new B2(i,T,b,s),c.push(C),d.set(T,C)),C}function _(b){if(--b.usedTimes===0){let T=c.indexOf(b);c[T]=c[c.length-1],c.pop(),d.delete(b.cacheKey),b.destroy()}}function S(b){a.remove(b)}function A(){a.dispose()}return{getParameters:y,getProgramCacheKey:g,getUniforms:E,acquireProgram:x,releaseProgram:_,releaseShaderCache:S,programs:c,dispose:A}}function H2(){let i=new WeakMap;function t(o){return i.has(o)}function e(o){let a=i.get(o);return a===void 0&&(a={},i.set(o,a)),a}function n(o){i.delete(o)}function s(o,a,l){i.get(o)[a]=l}function r(){i=new WeakMap}return{has:t,get:e,remove:n,update:s,dispose:r}}function V2(i,t){return i.groupOrder!==t.groupOrder?i.groupOrder-t.groupOrder:i.renderOrder!==t.renderOrder?i.renderOrder-t.renderOrder:i.material.id!==t.material.id?i.material.id-t.material.id:i.materialVariant!==t.materialVariant?i.materialVariant-t.materialVariant:i.z!==t.z?i.z-t.z:i.id-t.id}function Ah(i,t){return i.groupOrder!==t.groupOrder?i.groupOrder-t.groupOrder:i.renderOrder!==t.renderOrder?i.renderOrder-t.renderOrder:i.z!==t.z?t.z-i.z:i.id-t.id}function Rh(){let i=[],t=0,e=[],n=[],s=[];function r(){t=0,e.length=0,n.length=0,s.length=0}function o(u){let f=0;return u.isInstancedMesh&&(f+=2),u.isSkinnedMesh&&(f+=1),f}function a(u,f,m,y,g,p){let M=i[t];return M===void 0?(M={id:u.id,object:u,geometry:f,material:m,materialVariant:o(u),groupOrder:y,renderOrder:u.renderOrder,z:g,group:p},i[t]=M):(M.id=u.id,M.object=u,M.geometry=f,M.material=m,M.materialVariant=o(u),M.groupOrder=y,M.renderOrder=u.renderOrder,M.z=g,M.group=p),t++,M}function l(u,f,m,y,g,p,M){M.reversedDepth===!0&&(g=-g);let E=a(u,f,m,y,g,p);m.transmission>0?n.push(E):m.transparent===!0?s.push(E):e.push(E)}function c(u,f,m,y,g,p){let M=a(u,f,m,y,g,p);m.transmission>0?n.unshift(M):m.transparent===!0?s.unshift(M):e.unshift(M)}function d(u,f){e.length>1&&e.sort(u||V2),n.length>1&&n.sort(f||Ah),s.length>1&&s.sort(f||Ah)}function h(){for(let u=t,f=i.length;u<f;u++){let m=i[u];if(m.id===null)break;m.id=null,m.object=null,m.geometry=null,m.material=null,m.group=null}}return{opaque:e,transmissive:n,transparent:s,init:r,push:l,unshift:c,finish:h,sort:d}}function G2(){let i=new WeakMap;function t(n,s){let r=i.get(n),o;return r===void 0?(o=new Rh,i.set(n,[o])):s>=r.length?(o=new Rh,r.push(o)):o=r[s],o}function e(){i=new WeakMap}return{get:t,dispose:e}}function W2(){let i={};return{get:function(t){if(i[t.id]!==void 0)return i[t.id];let e;switch(t.type){case"SunLight":case"DirectionalLight":e={direction:new I,color:new Xt};break;case"SpotLight":e={position:new I,direction:new I,color:new Xt,distance:0,coneCos:0,penumbraCos:0,decay:0};break;case"PointLight":e={position:new I,color:new Xt,distance:0,decay:0};break;case"HemisphereLight":e={direction:new I,skyColor:new Xt,groundColor:new Xt};break;case"RectAreaLight":e={color:new Xt,position:new I,halfWidth:new I,halfHeight:new I};break}return i[t.id]=e,e}}}function X2(){let i={};return{get:function(t){if(i[t.id]!==void 0)return i[t.id];let e;switch(t.type){case"SunLight":case"DirectionalLight":e={shadowIntensity:1,shadowBias:0,shadowNormalBias:0,shadowRadius:1,shadowMapSize:new at};break;case"SpotLight":e={shadowIntensity:1,shadowBias:0,shadowNormalBias:0,shadowRadius:1,shadowMapSize:new at};break;case"PointLight":e={shadowIntensity:1,shadowBias:0,shadowNormalBias:0,shadowRadius:1,shadowMapSize:new at,shadowCameraNear:1,shadowCameraFar:1e3};break}return i[t.id]=e,e}}}var q2=0;function Y2(i,t){return(t.castShadow?2:0)-(i.castShadow?2:0)+(t.map?1:0)-(i.map?1:0)}function $2(i){let t=new W2,e=X2(),n={version:0,hash:{sunLength:-1,directionalLength:-1,pointLength:-1,spotLength:-1,rectAreaLength:-1,hemiLength:-1,numSunShadows:-1,numDirectionalShadows:-1,numPointShadows:-1,numSpotShadows:-1,numSpotMaps:-1,numLightProbes:-1},ambient:[0,0,0],probe:[],sun:[],sunShadow:[],sunShadowMap:[],sunShadowMatrix:[],sunShadowCascade:[],directional:[],directionalShadow:[],directionalShadowMap:[],directionalShadowMatrix:[],spot:[],spotLightMap:[],spotShadow:[],spotShadowMap:[],spotLightMatrix:[],rectArea:[],rectAreaLTC1:null,rectAreaLTC2:null,point:[],pointShadow:[],pointShadowMap:[],pointShadowMatrix:[],hemi:[],numSpotLightShadowsWithMaps:0,numLightProbes:0};for(let c=0;c<9;c++)n.probe.push(new I);let s=new I,r=new re,o=new re;function a(c){let d=0,h=0,u=0;for(let F=0;F<9;F++)n.probe[F].set(0,0,0);let f=0,m=0,y=0,g=0,p=0,M=0,E=0,x=0,_=0,S=0,A=0,b=0,T=0,C=0;c.sort(Y2);for(let F=0,z=c.length;F<z;F++){let L=c[F],V=L.color,$=L.intensity,J=L.distance,rt=null;if(L.shadow&&L.shadow.map&&(L.shadow.map.texture.format===wi?rt=L.shadow.map.texture:rt=L.shadow.map.depthTexture||L.shadow.map.texture),L.isAmbientLight)d+=V.r*$,h+=V.g*$,u+=V.b*$;else if(L.isLightProbe){for(let k=0;k<9;k++)n.probe[k].addScaledVector(L.sh.coefficients[k],$);C++}else if(L.isSunLight){let k=t.get(L);if(k.color.copy(L.color).multiplyScalar(L.intensity),L.castShadow){let Z=L.shadow,U=e.get(L);U.shadowIntensity=Z.intensity,U.shadowBias=Z.bias,U.shadowNormalBias=Z.normalBias,U.shadowRadius=Z.radius,U.shadowMapSize.copy(Z.mapSize).multiply(Z.getFrameExtents()),n.sunShadow[m]=U,n.sunShadowMap[m]=rt;let st=Z.getViewportCount();for(let ot=0;ot<st;ot++)n.sunShadowMatrix[y+ot]=Z.getMatrix(ot),n.sunShadowCascade[y+ot]=Z._cascadeData[ot];y+=st,m++}n.sun[f]=k,f++}else if(L.isDirectionalLight){let k=t.get(L);if(k.color.copy(L.color).multiplyScalar(L.intensity),L.castShadow){let Z=L.shadow,U=e.get(L);U.shadowIntensity=Z.intensity,U.shadowBias=Z.bias,U.shadowNormalBias=Z.normalBias,U.shadowRadius=Z.radius,U.shadowMapSize=Z.mapSize,n.directionalShadow[g]=U,n.directionalShadowMap[g]=rt,n.directionalShadowMatrix[g]=L.shadow.matrix,_++}n.directional[g]=k,g++}else if(L.isSpotLight){let k=t.get(L);k.position.setFromMatrixPosition(L.matrixWorld),k.color.copy(V).multiplyScalar($),k.distance=J,k.coneCos=Math.cos(L.angle),k.penumbraCos=Math.cos(L.angle*(1-L.penumbra)),k.decay=L.decay,n.spot[M]=k;let Z=L.shadow;if(L.map&&(n.spotLightMap[b]=L.map,b++,Z.updateMatrices(L),L.castShadow&&T++),n.spotLightMatrix[M]=Z.matrix,L.castShadow){let U=e.get(L);U.shadowIntensity=Z.intensity,U.shadowBias=Z.bias,U.shadowNormalBias=Z.normalBias,U.shadowRadius=Z.radius,U.shadowMapSize=Z.mapSize,n.spotShadow[M]=U,n.spotShadowMap[M]=rt,A++}M++}else if(L.isRectAreaLight){let k=t.get(L);k.color.copy(V).multiplyScalar($),k.halfWidth.set(L.width*.5,0,0),k.halfHeight.set(0,L.height*.5,0),n.rectArea[E]=k,E++}else if(L.isPointLight){let k=t.get(L);if(k.color.copy(L.color).multiplyScalar(L.intensity),k.distance=L.distance,k.decay=L.decay,L.castShadow){let Z=L.shadow,U=e.get(L);U.shadowIntensity=Z.intensity,U.shadowBias=Z.bias,U.shadowNormalBias=Z.normalBias,U.shadowRadius=Z.radius,U.shadowMapSize=Z.mapSize,U.shadowCameraNear=Z.camera.near,U.shadowCameraFar=Z.camera.far,n.pointShadow[p]=U,n.pointShadowMap[p]=rt,n.pointShadowMatrix[p]=L.shadow.matrix,S++}n.point[p]=k,p++}else if(L.isHemisphereLight){let k=t.get(L);k.skyColor.copy(L.color).multiplyScalar($),k.groundColor.copy(L.groundColor).multiplyScalar($),n.hemi[x]=k,x++}}E>0&&(i.has("OES_texture_float_linear")===!0?(n.rectAreaLTC1=wt.LTC_FLOAT_1,n.rectAreaLTC2=wt.LTC_FLOAT_2):(n.rectAreaLTC1=wt.LTC_HALF_1,n.rectAreaLTC2=wt.LTC_HALF_2)),n.ambient[0]=d,n.ambient[1]=h,n.ambient[2]=u;let N=n.hash;(N.sunLength!==f||N.directionalLength!==g||N.pointLength!==p||N.spotLength!==M||N.rectAreaLength!==E||N.hemiLength!==x||N.numSunShadows!==m||N.numDirectionalShadows!==_||N.numPointShadows!==S||N.numSpotShadows!==A||N.numSpotMaps!==b||N.numLightProbes!==C)&&(n.sun.length=f,n.directional.length=g,n.spot.length=M,n.rectArea.length=E,n.point.length=p,n.hemi.length=x,n.sunShadow.length=m,n.sunShadowMap.length=m,n.sunShadowMatrix.length=y,n.sunShadowCascade.length=y,n.directionalShadow.length=_,n.directionalShadowMap.length=_,n.directionalShadowMatrix.length=_,n.pointShadow.length=S,n.pointShadowMap.length=S,n.pointShadowMatrix.length=S,n.spotShadow.length=A,n.spotShadowMap.length=A,n.spotLightMatrix.length=A+b-T,n.spotLightMap.length=b,n.numSpotLightShadowsWithMaps=T,n.numLightProbes=C,N.sunLength=f,N.directionalLength=g,N.pointLength=p,N.spotLength=M,N.rectAreaLength=E,N.hemiLength=x,N.numSunShadows=m,N.numDirectionalShadows=_,N.numPointShadows=S,N.numSpotShadows=A,N.numSpotMaps=b,N.numLightProbes=C,n.version=q2++)}function l(c,d){let h=0,u=0,f=0,m=0,y=0,g=0,p=d.matrixWorldInverse;for(let M=0,E=c.length;M<E;M++){let x=c[M];if(x.isSunLight){let _=n.sun[h];_.direction.setFromMatrixPosition(x.matrixWorld),_.direction.transformDirection(p),h++}else if(x.isDirectionalLight){let _=n.directional[u];_.direction.setFromMatrixPosition(x.matrixWorld),s.setFromMatrixPosition(x.target.matrixWorld),_.direction.sub(s),_.direction.transformDirection(p),u++}else if(x.isSpotLight){let _=n.spot[m];_.position.setFromMatrixPosition(x.matrixWorld),_.position.applyMatrix4(p),_.direction.setFromMatrixPosition(x.matrixWorld),s.setFromMatrixPosition(x.target.matrixWorld),_.direction.sub(s),_.direction.transformDirection(p),m++}else if(x.isRectAreaLight){let _=n.rectArea[y];_.position.setFromMatrixPosition(x.matrixWorld),_.position.applyMatrix4(p),o.identity(),r.copy(x.matrixWorld),r.premultiply(p),o.extractRotation(r),_.halfWidth.set(x.width*.5,0,0),_.halfHeight.set(0,x.height*.5,0),_.halfWidth.applyMatrix4(o),_.halfHeight.applyMatrix4(o),y++}else if(x.isPointLight){let _=n.point[f];_.position.setFromMatrixPosition(x.matrixWorld),_.position.applyMatrix4(p),f++}else if(x.isHemisphereLight){let _=n.hemi[g];_.direction.setFromMatrixPosition(x.matrixWorld),_.direction.transformDirection(p),g++}}}return{setup:a,setupView:l,state:n}}function Ch(i){let t=new $2(i),e=[],n=[],s=[];function r(u){h.camera=u,e.length=0,n.length=0,s.length=0}function o(u){e.push(u)}function a(u){n.push(u)}function l(u){s.push(u)}function c(){t.setup(e)}function d(u){t.setupView(e,u)}let h={lightsArray:e,shadowsArray:n,lightProbeGridArray:s,camera:null,lights:t,transmissionRenderTarget:{},textureUnits:0};return{init:r,state:h,setupLights:c,setupLightsView:d,pushLight:o,pushShadow:a,pushLightProbeGrid:l}}function Z2(i){let t=new WeakMap;function e(s,r=0){let o=t.get(s),a;return o===void 0?(a=new Ch(i),t.set(s,[a])):r>=o.length?(a=new Ch(i),o.push(a)):a=o[r],a}function n(){t=new WeakMap}return{get:e,dispose:n}}var J2=`void main() {
	gl_Position = vec4( position, 1.0 );
}`,K2=`uniform sampler2D shadow_pass;
uniform vec2 resolution;
uniform float radius;
void main() {
	const float samples = float( VSM_SAMPLES );
	float mean = 0.0;
	float squared_mean = 0.0;
	float uvStride = samples <= 1.0 ? 0.0 : 2.0 / ( samples - 1.0 );
	float uvStart = samples <= 1.0 ? 0.0 : - 1.0;
	for ( float i = 0.0; i < samples; i ++ ) {
		float uvOffset = uvStart + i * uvStride;
		#ifdef HORIZONTAL_PASS
			vec2 distribution = texture2D( shadow_pass, ( gl_FragCoord.xy + vec2( uvOffset, 0.0 ) * radius ) / resolution ).rg;
			mean += distribution.x;
			squared_mean += distribution.y * distribution.y + distribution.x * distribution.x;
		#else
			float depth = texture2D( shadow_pass, ( gl_FragCoord.xy + vec2( 0.0, uvOffset ) * radius ) / resolution ).r;
			mean += depth;
			squared_mean += depth * depth;
		#endif
	}
	mean = mean / samples;
	squared_mean = squared_mean / samples;
	float std_dev = sqrt( max( 0.0, squared_mean - mean * mean ) );
	gl_FragColor = vec4( mean, std_dev, 0.0, 1.0 );
}`,j2=[new I(1,0,0),new I(-1,0,0),new I(0,1,0),new I(0,-1,0),new I(0,0,1),new I(0,0,-1)],Q2=[new I(0,-1,0),new I(0,-1,0),new I(0,0,1),new I(0,0,-1),new I(0,-1,0),new I(0,-1,0)],Ih=new re,oo=new I,e0=new I;function tx(i,t,e){let n=new Es,s=new at,r=new at,o=new oe,a=new fa,l=new pa,c={},d=e.maxTextureSize,h={[bi]:je,[je]:bi,[qe]:qe},u=new pe({defines:{VSM_SAMPLES:8},uniforms:{shadow_pass:{value:null},resolution:{value:new at},radius:{value:4}},vertexShader:J2,fragmentShader:K2}),f=u.clone();f.defines.HORIZONTAL_PASS=1;let m=new fe;m.setAttribute("position",new Ke(new Float32Array([-1,-1,.5,3,-1,.5,-1,3,.5]),3));let y=new se(m,u),g=this;this.enabled=!1,this.autoUpdate=!0,this.needsUpdate=!1,this.type=qr;let p=this.type;this.render=function(S,A,b){if(g.enabled===!1||g.autoUpdate===!1&&g.needsUpdate===!1||S.length===0)return;this.type===wu&&(Yt("WebGLShadowMap: PCFSoftShadowMap has been removed. Using PCFShadowMap instead."),this.type=qr);let T=i.getRenderTarget(),C=i.getActiveCubeFace(),N=i.getActiveMipmapLevel(),F=i.state;F.setBlending(fn),F.buffers.depth.getReversed()===!0?F.buffers.color.setClear(0,0,0,0):F.buffers.color.setClear(1,1,1,1),F.buffers.depth.setTest(!0),F.setScissorTest(!1);let z=p!==this.type;z&&A.traverse(function(L){L.material&&(Array.isArray(L.material)?L.material.forEach(V=>V.needsUpdate=!0):L.material.needsUpdate=!0)});for(let L=0,V=S.length;L<V;L++){let $=S[L],J=$.shadow;if(J===void 0){Yt("WebGLShadowMap:",$,"has no shadow.");continue}if(J.autoUpdate===!1&&J.needsUpdate===!1)continue;s.copy(J.mapSize);let rt=J.getFrameExtents();s.multiply(rt),r.copy(J.mapSize),(s.x>d||s.y>d)&&(s.x>d&&(r.x=Math.floor(d/rt.x),s.x=r.x*rt.x,J.mapSize.x=r.x),s.y>d&&(r.y=Math.floor(d/rt.y),s.y=r.y*rt.y,J.mapSize.y=r.y));let k=i.state.buffers.depth.getReversed();if(J.camera._reversedDepth=k,J.map===null||z===!0){if(J.map!==null&&(J.map.depthTexture!==null&&(J.map.depthTexture.dispose(),J.map.depthTexture=null),J.map.dispose()),this.type===Ns){if($.isPointLight){Yt("WebGLShadowMap: VSM shadow maps are not supported for PointLights. Use PCF or BasicShadowMap instead.");continue}J.map=new Te(s.x,s.y,{format:wi,type:Be,minFilter:Ne,magFilter:Ne,generateMipmaps:!1}),J.map.texture.name=$.name+".shadowMap",J.map.depthTexture=new mi(s.x,s.y,wn),J.map.depthTexture.name=$.name+".shadowMapDepth",J.map.depthTexture.format=Dn,J.map.depthTexture.compareFunction=null,J.map.depthTexture.minFilter=De,J.map.depthTexture.magFilter=De}else $.isPointLight?(J.map=new xl(s.x),J.map.depthTexture=new oa(s.x,Sn)):(J.map=new Te(s.x,s.y),J.map.depthTexture=new mi(s.x,s.y,Sn)),J.map.depthTexture.name=$.name+".shadowMap",J.map.depthTexture.format=Dn,this.type===qr?(J.map.depthTexture.compareFunction=k?fl:dl,J.map.depthTexture.minFilter=Ne,J.map.depthTexture.magFilter=Ne):(J.map.depthTexture.compareFunction=null,J.map.depthTexture.minFilter=De,J.map.depthTexture.magFilter=De);J.camera.updateProjectionMatrix()}J.map.isWebGLCubeRenderTarget!==!0&&(J.map.width!==s.x||J.map.height!==s.y)&&J.map.setSize(s.x,s.y);let Z=J.map.isWebGLCubeRenderTarget?6:J.getViewportCount();$.isPointLight!==!0&&J.updateMatrices($,b);for(let U=0;U<Z;U++){let st=J.getCamera(U);if($.isPointLight){let ot=J.camera,lt=J.matrix,It=$.distance||ot.far;It!==ot.far&&(ot.far=It,ot.updateProjectionMatrix()),oo.setFromMatrixPosition($.matrixWorld),ot.position.copy(oo),e0.copy(ot.position),e0.add(j2[U]),ot.up.copy(Q2[U]),ot.lookAt(e0),ot.updateMatrixWorld(),lt.makeTranslation(-oo.x,-oo.y,-oo.z),Ih.multiplyMatrices(ot.projectionMatrix,ot.matrixWorldInverse),J._frustum.setFromProjectionMatrix(Ih,ot.coordinateSystem,ot.reversedDepth)}if(J.map.isWebGLCubeRenderTarget)i.setRenderTarget(J.map,U),i.clear();else{U===0&&(i.setRenderTarget(J.map),i.clear());let ot=J.getViewport(U);o.set(r.x*ot.x,r.y*ot.y,r.x*ot.z,r.y*ot.w),F.viewport(o)}n=J.getFrustum(U),x(A,b,st,$,this.type)}J.isPointLightShadow!==!0&&this.type===Ns&&M(J,b),J.needsUpdate=!1}p=this.type,g.needsUpdate=!1,i.setRenderTarget(T,C,N)};function M(S,A){let b=t.update(y);u.defines.VSM_SAMPLES!==S.blurSamples&&(u.defines.VSM_SAMPLES=S.blurSamples,f.defines.VSM_SAMPLES=S.blurSamples,u.needsUpdate=!0,f.needsUpdate=!0),S.mapPass===null?S.mapPass=new Te(s.x,s.y,{format:wi,type:Be}):(S.mapPass.width!==S.map.width||S.mapPass.height!==S.map.height)&&S.mapPass.setSize(S.map.width,S.map.height),u.uniforms.shadow_pass.value=S.map.depthTexture,u.uniforms.resolution.value.set(S.map.width,S.map.height),u.uniforms.radius.value=S.radius,i.setRenderTarget(S.mapPass),i.clear(),i.renderBufferDirect(A,null,b,u,y,null),f.uniforms.shadow_pass.value=S.mapPass.texture,f.uniforms.resolution.value.set(S.map.width,S.map.height),f.uniforms.radius.value=S.radius,i.setRenderTarget(S.map),i.clear(),i.renderBufferDirect(A,null,b,f,y,null)}function E(S,A,b,T){let C=null,N=b.isPointLight===!0?S.customDistanceMaterial:S.customDepthMaterial;if(N!==void 0)C=N;else if(C=b.isPointLight===!0?l:a,i.localClippingEnabled&&A.clipShadows===!0&&Array.isArray(A.clippingPlanes)&&A.clippingPlanes.length!==0||A.displacementMap&&A.displacementScale!==0||A.alphaMap&&A.alphaTest>0||A.map&&A.alphaTest>0||A.alphaToCoverage===!0){let F=C.uuid,z=A.uuid,L=c[F];L===void 0&&(L={},c[F]=L);let V=L[z];V===void 0&&(V=C.clone(),L[z]=V,A.addEventListener("dispose",_)),C=V}if(C.visible=A.visible,C.wireframe=A.wireframe,T===Ns?C.side=A.shadowSide!==null?A.shadowSide:A.side:C.side=A.shadowSide!==null?A.shadowSide:h[A.side],C.alphaMap=A.alphaMap,C.alphaTest=A.alphaToCoverage===!0?.5:A.alphaTest,C.map=A.map,C.clipShadows=A.clipShadows,C.clippingPlanes=A.clippingPlanes,C.clipIntersection=A.clipIntersection,C.displacementMap=A.displacementMap,C.displacementScale=A.displacementScale,C.displacementBias=A.displacementBias,C.wireframeLinewidth=A.wireframeLinewidth,C.linewidth=A.linewidth,b.isPointLight===!0&&C.isMeshDistanceMaterial===!0){let F=i.properties.get(C);F.light=b}return C}function x(S,A,b,T,C){if(S.visible===!1)return;if(S.layers.test(A.layers)&&(S.isMesh||S.isLine||S.isPoints)&&(S.castShadow||S.receiveShadow&&C===Ns)&&(!S.frustumCulled||S.intersectsFrustum(n))){S.modelViewMatrix.multiplyMatrices(b.matrixWorldInverse,S.matrixWorld);let z=t.update(S),L=S.material;if(Array.isArray(L)){let V=z.groups;for(let $=0,J=V.length;$<J;$++){let rt=V[$],k=L[rt.materialIndex];if(k&&k.visible){let Z=E(S,k,T,C);S.onBeforeShadow(i,S,A,b,z,Z,rt),i.renderBufferDirect(b,null,z,Z,S,rt),S.onAfterShadow(i,S,A,b,z,Z,rt)}}}else if(L.visible){let V=E(S,L,T,C);S.onBeforeShadow(i,S,A,b,z,V,null),i.renderBufferDirect(b,null,z,V,S,null),S.onAfterShadow(i,S,A,b,z,V,null)}}let F=S.children;for(let z=0,L=F.length;z<L;z++)x(F[z],A,b,T,C)}function _(S){S.target.removeEventListener("dispose",_);for(let b in c){let T=c[b],C=S.target.uuid;C in T&&(T[C].dispose(),delete T[C])}}}function ex(i,t){function e(){let O=!1,Mt=new oe,nt=null,Et=new oe(0,0,0,0);return{setMask:function(Ct){nt!==Ct&&!O&&(i.colorMask(Ct,Ct,Ct,Ct),nt=Ct)},setLocked:function(Ct){O=Ct},setClear:function(Ct,pt,Wt,zt,ye){ye===!0&&(Ct*=zt,pt*=zt,Wt*=zt),Mt.set(Ct,pt,Wt,zt),Et.equals(Mt)===!1&&(i.clearColor(Ct,pt,Wt,zt),Et.copy(Mt))},reset:function(){O=!1,nt=null,Et.set(-1,0,0,0)}}}function n(){let O=!1,Mt=!1,nt=null,Et=null,Ct=null;return{setReversed:function(pt){if(Mt!==pt){let Wt=t.get("EXT_clip_control");pt?Wt.clipControlEXT(Wt.LOWER_LEFT_EXT,Wt.ZERO_TO_ONE_EXT):Wt.clipControlEXT(Wt.LOWER_LEFT_EXT,Wt.NEGATIVE_ONE_TO_ONE_EXT),Mt=pt;let zt=Ct;Ct=null,this.setClear(zt)}},getReversed:function(){return Mt},setTest:function(pt){pt?Y(i.DEPTH_TEST):ct(i.DEPTH_TEST)},setMask:function(pt){nt!==pt&&!O&&(i.depthMask(pt),nt=pt)},setFunc:function(pt){if(Mt&&(pt=eh[pt]),Et!==pt){switch(pt){case qo:i.depthFunc(i.NEVER);break;case Yo:i.depthFunc(i.ALWAYS);break;case $o:i.depthFunc(i.LESS);break;case gs:i.depthFunc(i.LEQUAL);break;case Zo:i.depthFunc(i.EQUAL);break;case Jo:i.depthFunc(i.GEQUAL);break;case Ko:i.depthFunc(i.GREATER);break;case jo:i.depthFunc(i.NOTEQUAL);break;default:i.depthFunc(i.LEQUAL)}Et=pt}},setLocked:function(pt){O=pt},setClear:function(pt){Ct!==pt&&(Ct=pt,Mt&&(pt=1-pt),i.clearDepth(pt))},reset:function(){O=!1,nt=null,Et=null,Ct=null,Mt=!1}}}function s(){let O=!1,Mt=null,nt=null,Et=null,Ct=null,pt=null,Wt=null,zt=null,ye=null;return{setTest:function(ce){O||(ce?Y(i.STENCIL_TEST):ct(i.STENCIL_TEST))},setMask:function(ce){Mt!==ce&&!O&&(i.stencilMask(ce),Mt=ce)},setFunc:function(ce,mn,An){(nt!==ce||Et!==mn||Ct!==An)&&(i.stencilFunc(ce,mn,An),nt=ce,Et=mn,Ct=An)},setOp:function(ce,mn,An){(pt!==ce||Wt!==mn||zt!==An)&&(i.stencilOp(ce,mn,An),pt=ce,Wt=mn,zt=An)},setLocked:function(ce){O=ce},setClear:function(ce){ye!==ce&&(i.clearStencil(ce),ye=ce)},reset:function(){O=!1,Mt=null,nt=null,Et=null,Ct=null,pt=null,Wt=null,zt=null,ye=null}}}let r=new e,o=new n,a=new s,l=new WeakMap,c=new WeakMap,d={},h={},u={},f=new WeakMap,m=[],y=null,g=!1,p=null,M=null,E=null,x=null,_=null,S=null,A=null,b=new Xt(0,0,0),T=0,C=!1,N=null,F=null,z=null,L=null,V=null,$=i.getParameter(i.MAX_COMBINED_TEXTURE_IMAGE_UNITS),J=!1,rt=0,k=i.getParameter(i.VERSION);k.indexOf("WebGL")!==-1?(rt=parseFloat(/^WebGL (\d)/.exec(k)[1]),J=rt>=1):k.indexOf("OpenGL ES")!==-1&&(rt=parseFloat(/^OpenGL ES (\d)/.exec(k)[1]),J=rt>=2);let Z=null,U={},st=i.getParameter(i.SCISSOR_BOX),ot=i.getParameter(i.VIEWPORT),lt=new oe().fromArray(st),It=new oe().fromArray(ot);function bt(O,Mt,nt,Et){let Ct=new Uint8Array(4),pt=i.createTexture();i.bindTexture(O,pt),i.texParameteri(O,i.TEXTURE_MIN_FILTER,i.NEAREST),i.texParameteri(O,i.TEXTURE_MAG_FILTER,i.NEAREST);for(let Wt=0;Wt<nt;Wt++)O===i.TEXTURE_3D||O===i.TEXTURE_2D_ARRAY?i.texImage3D(Mt,0,i.RGBA,1,1,Et,0,i.RGBA,i.UNSIGNED_BYTE,Ct):i.texImage2D(Mt+Wt,0,i.RGBA,1,1,0,i.RGBA,i.UNSIGNED_BYTE,Ct);return pt}let q={};q[i.TEXTURE_2D]=bt(i.TEXTURE_2D,i.TEXTURE_2D,1),q[i.TEXTURE_CUBE_MAP]=bt(i.TEXTURE_CUBE_MAP,i.TEXTURE_CUBE_MAP_POSITIVE_X,6),q[i.TEXTURE_2D_ARRAY]=bt(i.TEXTURE_2D_ARRAY,i.TEXTURE_2D_ARRAY,1,1),q[i.TEXTURE_3D]=bt(i.TEXTURE_3D,i.TEXTURE_3D,1,1),r.setClear(0,0,0,1),o.setClear(1),a.setClear(0),Y(i.DEPTH_TEST),o.setFunc(gs),ht(!1),dt(wc),Y(i.CULL_FACE),it(fn);function Y(O){d[O]!==!0&&(i.enable(O),d[O]=!0)}function ct(O){d[O]!==!1&&(i.disable(O),d[O]=!1)}function mt(O,Mt){return u[O]!==Mt?(i.bindFramebuffer(O,Mt),u[O]=Mt,O===i.DRAW_FRAMEBUFFER&&(u[i.FRAMEBUFFER]=Mt),O===i.FRAMEBUFFER&&(u[i.DRAW_FRAMEBUFFER]=Mt),!0):!1}function et(O,Mt){let nt=m,Et=!1;if(O){nt=f.get(Mt),nt===void 0&&(nt=[],f.set(Mt,nt));let Ct=O.textures;if(nt.length!==Ct.length||nt[0]!==i.COLOR_ATTACHMENT0){for(let pt=0,Wt=Ct.length;pt<Wt;pt++)nt[pt]=i.COLOR_ATTACHMENT0+pt;nt.length=Ct.length,Et=!0}}else nt[0]!==i.BACK&&(nt[0]=i.BACK,Et=!0);Et&&i.drawBuffers(nt)}function _t(O){return y!==O?(i.useProgram(O),y=O,!0):!1}let Ht={[zi]:i.FUNC_ADD,[Eu]:i.FUNC_SUBTRACT,[Tu]:i.FUNC_REVERSE_SUBTRACT};Ht[Au]=i.MIN,Ht[Ru]=i.MAX;let G={[Fs]:i.ZERO,[Vn]:i.ONE,[Cu]:i.SRC_COLOR,[Yr]:i.SRC_ALPHA,[Nu]:i.SRC_ALPHA_SATURATE,[Du]:i.DST_COLOR,[Pu]:i.DST_ALPHA,[Iu]:i.ONE_MINUS_SRC_COLOR,[$r]:i.ONE_MINUS_SRC_ALPHA,[Uu]:i.ONE_MINUS_DST_COLOR,[Lu]:i.ONE_MINUS_DST_ALPHA,[Fu]:i.CONSTANT_COLOR,[Bu]:i.ONE_MINUS_CONSTANT_COLOR,[Ou]:i.CONSTANT_ALPHA,[zu]:i.ONE_MINUS_CONSTANT_ALPHA};function it(O,Mt,nt,Et,Ct,pt,Wt,zt,ye,ce){if(O===fn){g===!0&&(ct(i.BLEND),g=!1);return}if(g===!1&&(Y(i.BLEND),g=!0),O!==Oi){if(O!==p||ce!==C){if((M!==zi||_!==zi)&&(i.blendEquation(i.FUNC_ADD),M=zi,_=zi),ce)switch(O){case Hn:i.blendFuncSeparate(i.ONE,i.ONE_MINUS_SRC_ALPHA,i.ONE,i.ONE_MINUS_SRC_ALPHA);break;case bn:i.blendFunc(i.ONE,i.ONE);break;case Ec:i.blendFuncSeparate(i.ZERO,i.ONE_MINUS_SRC_COLOR,i.ZERO,i.ONE);break;case Tc:i.blendFuncSeparate(i.DST_COLOR,i.ONE_MINUS_SRC_ALPHA,i.ZERO,i.ONE);break;default:$t("WebGLState: Invalid blending: ",O);break}else switch(O){case Hn:i.blendFuncSeparate(i.SRC_ALPHA,i.ONE_MINUS_SRC_ALPHA,i.ONE,i.ONE_MINUS_SRC_ALPHA);break;case bn:i.blendFuncSeparate(i.SRC_ALPHA,i.ONE,i.ONE,i.ONE);break;case Ec:$t("WebGLState: SubtractiveBlending requires material.premultipliedAlpha = true");break;case Tc:$t("WebGLState: MultiplyBlending requires material.premultipliedAlpha = true");break;default:$t("WebGLState: Invalid blending: ",O);break}E=null,x=null,S=null,A=null,b.set(0,0,0),T=0,p=O,C=ce}return}Ct=Ct||Mt,pt=pt||nt,Wt=Wt||Et,(Mt!==M||Ct!==_)&&(i.blendEquationSeparate(Ht[Mt],Ht[Ct]),M=Mt,_=Ct),(nt!==E||Et!==x||pt!==S||Wt!==A)&&(i.blendFuncSeparate(G[nt],G[Et],G[pt],G[Wt]),E=nt,x=Et,S=pt,A=Wt),(zt.equals(b)===!1||ye!==T)&&(i.blendColor(zt.r,zt.g,zt.b,ye),b.copy(zt),T=ye),p=O,C=!1}function ut(O,Mt){O.side===qe?ct(i.CULL_FACE):Y(i.CULL_FACE);let nt=O.side===je;Mt&&(nt=!nt),ht(nt),O.blending===Hn&&O.transparent===!1?it(fn):it(O.blending,O.blendEquation,O.blendSrc,O.blendDst,O.blendEquationAlpha,O.blendSrcAlpha,O.blendDstAlpha,O.blendColor,O.blendAlpha,O.premultipliedAlpha),o.setFunc(O.depthFunc),o.setTest(O.depthTest),o.setMask(O.depthWrite),r.setMask(O.colorWrite);let Et=O.stencilWrite;a.setTest(Et),Et&&(a.setMask(O.stencilWriteMask),a.setFunc(O.stencilFunc,O.stencilRef,O.stencilFuncMask),a.setOp(O.stencilFail,O.stencilZFail,O.stencilZPass)),St(O.polygonOffset,O.polygonOffsetFactor,O.polygonOffsetUnits),O.alphaToCoverage===!0?Y(i.SAMPLE_ALPHA_TO_COVERAGE):ct(i.SAMPLE_ALPHA_TO_COVERAGE)}function ht(O){N!==O&&(O?i.frontFace(i.CW):i.frontFace(i.CCW),N=O)}function dt(O){O!==Mu?(Y(i.CULL_FACE),O!==F&&(O===wc?i.cullFace(i.BACK):O===Su?i.cullFace(i.FRONT):i.cullFace(i.FRONT_AND_BACK))):ct(i.CULL_FACE),F=O}function At(O){O!==z&&(J&&i.lineWidth(O),z=O)}function St(O,Mt,nt){O?(Y(i.POLYGON_OFFSET_FILL),(L!==Mt||V!==nt)&&(L=Mt,V=nt,o.getReversed()&&(Mt=-Mt),i.polygonOffset(Mt,nt))):ct(i.POLYGON_OFFSET_FILL)}function Ft(O){O?Y(i.SCISSOR_TEST):ct(i.SCISSOR_TEST)}function Vt(O){O===void 0&&(O=i.TEXTURE0+$-1),Z!==O&&(i.activeTexture(O),Z=O)}function D(O,Mt,nt){nt===void 0&&(Z===null?nt=i.TEXTURE0+$-1:nt=Z);let Et=U[nt];Et===void 0&&(Et={type:void 0,texture:void 0},U[nt]=Et),(Et.type!==O||Et.texture!==Mt)&&(Z!==nt&&(i.activeTexture(nt),Z=nt),i.bindTexture(O,Mt||q[O]),Et.type=O,Et.texture=Mt)}function Gt(){let O=U[Z];O!==void 0&&O.type!==void 0&&(i.bindTexture(O.type,null),O.type=void 0,O.texture=void 0)}function qt(){try{i.compressedTexImage2D(...arguments)}catch(O){$t("WebGLState:",O)}}function R(){try{i.compressedTexImage3D(...arguments)}catch(O){$t("WebGLState:",O)}}function v(){try{i.texSubImage2D(...arguments)}catch(O){$t("WebGLState:",O)}}function P(){try{i.texSubImage3D(...arguments)}catch(O){$t("WebGLState:",O)}}function H(){try{i.compressedTexSubImage2D(...arguments)}catch(O){$t("WebGLState:",O)}}function K(){try{i.compressedTexSubImage3D(...arguments)}catch(O){$t("WebGLState:",O)}}function ft(){try{i.texStorage2D(...arguments)}catch(O){$t("WebGLState:",O)}}function gt(){try{i.texStorage3D(...arguments)}catch(O){$t("WebGLState:",O)}}function Q(){try{i.texImage2D(...arguments)}catch(O){$t("WebGLState:",O)}}function tt(){try{i.texImage3D(...arguments)}catch(O){$t("WebGLState:",O)}}function yt(O){return h[O]!==void 0?h[O]:i.getParameter(O)}function Ut(O,Mt){h[O]!==Mt&&(i.pixelStorei(O,Mt),h[O]=Mt)}function vt(O){lt.equals(O)===!1&&(i.scissor(O.x,O.y,O.z,O.w),lt.copy(O))}function xt(O){It.equals(O)===!1&&(i.viewport(O.x,O.y,O.z,O.w),It.copy(O))}function Pt(O,Mt){let nt=c.get(Mt);nt===void 0&&(nt=new WeakMap,c.set(Mt,nt));let Et=nt.get(O);Et===void 0&&(Et=i.getUniformBlockIndex(Mt,O.name),nt.set(O,Et))}function Nt(O,Mt){let Et=c.get(Mt).get(O);l.get(Mt)!==Et&&(i.uniformBlockBinding(Mt,Et,O.__bindingPointIndex),l.set(Mt,Et))}function Zt(){i.disable(i.BLEND),i.disable(i.CULL_FACE),i.disable(i.DEPTH_TEST),i.disable(i.POLYGON_OFFSET_FILL),i.disable(i.SCISSOR_TEST),i.disable(i.STENCIL_TEST),i.disable(i.SAMPLE_ALPHA_TO_COVERAGE),i.blendEquation(i.FUNC_ADD),i.blendFunc(i.ONE,i.ZERO),i.blendFuncSeparate(i.ONE,i.ZERO,i.ONE,i.ZERO),i.blendColor(0,0,0,0),i.colorMask(!0,!0,!0,!0),i.clearColor(0,0,0,0),i.depthMask(!0),i.depthFunc(i.LESS),o.setReversed(!1),i.clearDepth(1),i.stencilMask(4294967295),i.stencilFunc(i.ALWAYS,0,4294967295),i.stencilOp(i.KEEP,i.KEEP,i.KEEP),i.clearStencil(0),i.cullFace(i.BACK),i.frontFace(i.CCW),i.polygonOffset(0,0),i.activeTexture(i.TEXTURE0),i.bindFramebuffer(i.FRAMEBUFFER,null),i.bindFramebuffer(i.DRAW_FRAMEBUFFER,null),i.bindFramebuffer(i.READ_FRAMEBUFFER,null),i.useProgram(null),i.lineWidth(1),i.scissor(0,0,i.canvas.width,i.canvas.height),i.viewport(0,0,i.canvas.width,i.canvas.height),i.pixelStorei(i.PACK_ALIGNMENT,4),i.pixelStorei(i.UNPACK_ALIGNMENT,4),i.pixelStorei(i.UNPACK_FLIP_Y_WEBGL,!1),i.pixelStorei(i.UNPACK_PREMULTIPLY_ALPHA_WEBGL,!1),i.pixelStorei(i.UNPACK_COLORSPACE_CONVERSION_WEBGL,i.BROWSER_DEFAULT_WEBGL),i.pixelStorei(i.PACK_ROW_LENGTH,0),i.pixelStorei(i.PACK_SKIP_PIXELS,0),i.pixelStorei(i.PACK_SKIP_ROWS,0),i.pixelStorei(i.UNPACK_ROW_LENGTH,0),i.pixelStorei(i.UNPACK_IMAGE_HEIGHT,0),i.pixelStorei(i.UNPACK_SKIP_PIXELS,0),i.pixelStorei(i.UNPACK_SKIP_ROWS,0),i.pixelStorei(i.UNPACK_SKIP_IMAGES,0),d={},h={},Z=null,U={},u={},f=new WeakMap,m=[],y=null,g=!1,p=null,M=null,E=null,x=null,_=null,S=null,A=null,b=new Xt(0,0,0),T=0,C=!1,N=null,F=null,z=null,L=null,V=null,lt.set(0,0,i.canvas.width,i.canvas.height),It.set(0,0,i.canvas.width,i.canvas.height),r.reset(),o.reset(),a.reset()}return{buffers:{color:r,depth:o,stencil:a},enable:Y,disable:ct,bindFramebuffer:mt,drawBuffers:et,useProgram:_t,setBlending:it,setMaterial:ut,setFlipSided:ht,setCullFace:dt,setLineWidth:At,setPolygonOffset:St,setScissorTest:Ft,activeTexture:Vt,bindTexture:D,unbindTexture:Gt,compressedTexImage2D:qt,compressedTexImage3D:R,texImage2D:Q,texImage3D:tt,pixelStorei:Ut,getParameter:yt,updateUBOMapping:Pt,uniformBlockBinding:Nt,texStorage2D:ft,texStorage3D:gt,texSubImage2D:v,texSubImage3D:P,compressedTexSubImage2D:H,compressedTexSubImage3D:K,scissor:vt,viewport:xt,reset:Zt}}function nx(i,t,e,n,s,r,o){let a=t.has("WEBGL_multisampled_render_to_texture")?t.get("WEBGL_multisampled_render_to_texture"):null,l=typeof navigator>"u"?!1:/OculusBrowser/g.test(navigator.userAgent),c=new at,d=new WeakMap,h=new Set,u,f=new WeakMap,m=!1;try{m=typeof OffscreenCanvas<"u"&&new OffscreenCanvas(1,1).getContext("2d")!==null}catch{}function y(R,v){return m?new OffscreenCanvas(R,v):ys("canvas")}function g(R,v,P){let H=1,K=qt(R);if((K.width>P||K.height>P)&&(H=P/Math.max(K.width,K.height)),H<1)if(typeof HTMLImageElement<"u"&&R instanceof HTMLImageElement||typeof HTMLCanvasElement<"u"&&R instanceof HTMLCanvasElement||typeof ImageBitmap<"u"&&R instanceof ImageBitmap||typeof VideoFrame<"u"&&R instanceof VideoFrame){let ft=Math.floor(H*K.width),gt=Math.floor(H*K.height);u===void 0&&(u=y(ft,gt));let Q=v?y(ft,gt):u;return Q.width=ft,Q.height=gt,Q.getContext("2d").drawImage(R,0,0,ft,gt),Yt("WebGLRenderer: Texture has been resized from ("+K.width+"x"+K.height+") to ("+ft+"x"+gt+")."),Q}else return"data"in R&&Yt("WebGLRenderer: Image in DataTexture is too big ("+K.width+"x"+K.height+")."),R;return R}function p(R){return R.generateMipmaps}function M(R){i.generateMipmap(R)}function E(R){return R.isWebGLCubeRenderTarget?i.TEXTURE_CUBE_MAP:R.isWebGL3DRenderTarget?i.TEXTURE_3D:R.isWebGLArrayRenderTarget||R.isCompressedArrayTexture?i.TEXTURE_2D_ARRAY:i.TEXTURE_2D}function x(R,v,P,H,K,ft=!1){if(R!==null){if(i[R]!==void 0)return i[R];Yt("WebGLRenderer: Attempt to use non-existing WebGL internal format '"+R+"'")}let gt;H&&(gt=t.get("EXT_texture_norm16"),gt||Yt("WebGLRenderer: Unable to use normalized textures without EXT_texture_norm16 extension"));let Q=v;if(v===i.RED&&(P===i.FLOAT&&(Q=i.R32F),P===i.HALF_FLOAT&&(Q=i.R16F),P===i.UNSIGNED_BYTE&&(Q=i.R8),P===i.UNSIGNED_SHORT&&gt&&(Q=gt.R16_EXT),P===i.SHORT&&gt&&(Q=gt.R16_SNORM_EXT)),v===i.RED_INTEGER&&(P===i.UNSIGNED_BYTE&&(Q=i.R8UI),P===i.UNSIGNED_SHORT&&(Q=i.R16UI),P===i.UNSIGNED_INT&&(Q=i.R32UI),P===i.BYTE&&(Q=i.R8I),P===i.SHORT&&(Q=i.R16I),P===i.INT&&(Q=i.R32I)),v===i.RG&&(P===i.FLOAT&&(Q=i.RG32F),P===i.HALF_FLOAT&&(Q=i.RG16F),P===i.UNSIGNED_BYTE&&(Q=i.RG8),P===i.UNSIGNED_SHORT&&gt&&(Q=gt.RG16_EXT),P===i.SHORT&&gt&&(Q=gt.RG16_SNORM_EXT)),v===i.RG_INTEGER&&(P===i.UNSIGNED_BYTE&&(Q=i.RG8UI),P===i.UNSIGNED_SHORT&&(Q=i.RG16UI),P===i.UNSIGNED_INT&&(Q=i.RG32UI),P===i.BYTE&&(Q=i.RG8I),P===i.SHORT&&(Q=i.RG16I),P===i.INT&&(Q=i.RG32I)),v===i.RGB_INTEGER&&(P===i.UNSIGNED_BYTE&&(Q=i.RGB8UI),P===i.UNSIGNED_SHORT&&(Q=i.RGB16UI),P===i.UNSIGNED_INT&&(Q=i.RGB32UI),P===i.BYTE&&(Q=i.RGB8I),P===i.SHORT&&(Q=i.RGB16I),P===i.INT&&(Q=i.RGB32I)),v===i.RGBA_INTEGER&&(P===i.UNSIGNED_BYTE&&(Q=i.RGBA8UI),P===i.UNSIGNED_SHORT&&(Q=i.RGBA16UI),P===i.UNSIGNED_INT&&(Q=i.RGBA32UI),P===i.BYTE&&(Q=i.RGBA8I),P===i.SHORT&&(Q=i.RGBA16I),P===i.INT&&(Q=i.RGBA32I)),v===i.RGB&&(P===i.UNSIGNED_SHORT&&gt&&(Q=gt.RGB16_EXT),P===i.SHORT&&gt&&(Q=gt.RGB16_SNORM_EXT),P===i.UNSIGNED_INT_5_9_9_9_REV&&(Q=i.RGB9_E5),P===i.UNSIGNED_INT_10F_11F_11F_REV&&(Q=i.R11F_G11F_B10F)),v===i.RGBA){let tt=ft?fr:ie.getTransfer(K);P===i.FLOAT&&(Q=i.RGBA32F),P===i.HALF_FLOAT&&(Q=i.RGBA16F),P===i.UNSIGNED_BYTE&&(Q=tt===he?i.SRGB8_ALPHA8:i.RGBA8),P===i.UNSIGNED_SHORT&&gt&&(Q=gt.RGBA16_EXT),P===i.SHORT&&gt&&(Q=gt.RGBA16_SNORM_EXT),P===i.UNSIGNED_SHORT_4_4_4_4&&(Q=i.RGBA4),P===i.UNSIGNED_SHORT_5_5_5_1&&(Q=i.RGB5_A1)}return(Q===i.R16F||Q===i.R32F||Q===i.RG16F||Q===i.RG32F||Q===i.RGBA16F||Q===i.RGBA32F)&&t.get("EXT_color_buffer_float"),Q}function _(R,v){let P;return R?v===null||v===Sn||v===zs?P=i.DEPTH24_STENCIL8:v===wn?P=i.DEPTH32F_STENCIL8:v===Os&&(P=i.DEPTH24_STENCIL8,Yt("DepthTexture: 16 bit depth attachment is not supported with stencil. Using 24-bit attachment.")):v===null||v===Sn||v===zs?P=i.DEPTH_COMPONENT24:v===wn?P=i.DEPTH_COMPONENT32F:v===Os&&(P=i.DEPTH_COMPONENT16),P}function S(R,v){return p(R)===!0||R.isFramebufferTexture&&R.minFilter!==De&&R.minFilter!==Ne?Math.log2(Math.max(v.width,v.height))+1:R.mipmaps!==void 0&&R.mipmaps.length>0?R.mipmaps.length:R.isCompressedTexture&&Array.isArray(R.image)?v.mipmaps.length:1}function A(R){let v=R.target;v.removeEventListener("dispose",A),T(v),v.isVideoTexture&&d.delete(v),v.isHTMLTexture&&h.delete(v)}function b(R){let v=R.target;v.removeEventListener("dispose",b),N(v)}function T(R){let v=n.get(R);if(v.__webglInit===void 0)return;let P=R.source,H=f.get(P);if(H){let K=H[v.__cacheKey];K.usedTimes--,K.usedTimes===0&&C(R),Object.keys(H).length===0&&f.delete(P)}n.remove(R)}function C(R){let v=n.get(R);i.deleteTexture(v.__webglTexture);let P=R.source,H=f.get(P);delete H[v.__cacheKey],o.memory.textures--}function N(R){let v=n.get(R);if(R.depthTexture&&(R.depthTexture.dispose(),n.remove(R.depthTexture)),R.isWebGLCubeRenderTarget)for(let H=0;H<6;H++){if(Array.isArray(v.__webglFramebuffer[H]))for(let K=0;K<v.__webglFramebuffer[H].length;K++)i.deleteFramebuffer(v.__webglFramebuffer[H][K]);else i.deleteFramebuffer(v.__webglFramebuffer[H]);v.__webglDepthbuffer&&i.deleteRenderbuffer(v.__webglDepthbuffer[H])}else{if(Array.isArray(v.__webglFramebuffer))for(let H=0;H<v.__webglFramebuffer.length;H++)i.deleteFramebuffer(v.__webglFramebuffer[H]);else i.deleteFramebuffer(v.__webglFramebuffer);if(v.__webglDepthbuffer&&i.deleteRenderbuffer(v.__webglDepthbuffer),v.__webglMultisampledFramebuffer&&i.deleteFramebuffer(v.__webglMultisampledFramebuffer),v.__webglColorRenderbuffer)for(let H=0;H<v.__webglColorRenderbuffer.length;H++)v.__webglColorRenderbuffer[H]&&i.deleteRenderbuffer(v.__webglColorRenderbuffer[H]);v.__webglDepthRenderbuffer&&i.deleteRenderbuffer(v.__webglDepthRenderbuffer)}let P=R.textures;for(let H=0,K=P.length;H<K;H++){let ft=n.get(P[H]);ft.__webglTexture&&(i.deleteTexture(ft.__webglTexture),o.memory.textures--),n.remove(P[H])}n.remove(R)}let F=0;function z(){F=0}function L(){return F}function V(R){F=R}function $(){let R=F;return R>=s.maxTextures&&Yt("WebGLTextures: Trying to use "+(R+1)+" texture units while this GPU supports only "+s.maxTextures),F+=1,R}function J(R){let v=[];return v.push(R.wrapS),v.push(R.wrapT),v.push(R.wrapR||0),v.push(R.magFilter),v.push(R.minFilter),v.push(R.anisotropy),v.push(R.internalFormat),v.push(R.format),v.push(R.type),v.push(R.generateMipmaps),v.push(R.premultiplyAlpha),v.push(R.flipY),v.push(R.unpackAlignment),v.push(R.colorSpace),v.join()}function rt(R,v){let P=n.get(R);if(R.isVideoTexture&&D(R),R.isRenderTargetTexture===!1&&R.isExternalTexture!==!0&&R.version>0&&P.__version!==R.version){let H=R.image;if(H===null)Yt("WebGLRenderer: Texture marked for update but no image data found.");else if(H.complete===!1)Yt("WebGLRenderer: Texture marked for update but image is incomplete");else{ct(P,R,v);return}}else R.isExternalTexture&&(P.__webglTexture=R.sourceTexture?R.sourceTexture:null);e.bindTexture(i.TEXTURE_2D,P.__webglTexture,i.TEXTURE0+v)}function k(R,v){let P=n.get(R);if(R.isRenderTargetTexture===!1&&R.version>0&&P.__version!==R.version){ct(P,R,v);return}else R.isExternalTexture&&(P.__webglTexture=R.sourceTexture?R.sourceTexture:null);e.bindTexture(i.TEXTURE_2D_ARRAY,P.__webglTexture,i.TEXTURE0+v)}function Z(R,v){let P=n.get(R);if(R.isRenderTargetTexture===!1&&R.version>0&&P.__version!==R.version){ct(P,R,v);return}e.bindTexture(i.TEXTURE_3D,P.__webglTexture,i.TEXTURE0+v)}function U(R,v){let P=n.get(R);if(R.isCubeDepthTexture!==!0&&R.version>0&&P.__version!==R.version){mt(P,R,v);return}e.bindTexture(i.TEXTURE_CUBE_MAP,P.__webglTexture,i.TEXTURE0+v)}let st={[pi]:i.REPEAT,[In]:i.CLAMP_TO_EDGE,[Qo]:i.MIRRORED_REPEAT},ot={[De]:i.NEAREST,[Vu]:i.NEAREST_MIPMAP_NEAREST,[Jr]:i.NEAREST_MIPMAP_LINEAR,[Ne]:i.LINEAR,[Ca]:i.LINEAR_MIPMAP_NEAREST,[Gn]:i.LINEAR_MIPMAP_LINEAR},lt={[qu]:i.NEVER,[Ku]:i.ALWAYS,[Yu]:i.LESS,[dl]:i.LEQUAL,[$u]:i.EQUAL,[fl]:i.GEQUAL,[Zu]:i.GREATER,[Ju]:i.NOTEQUAL};function It(R,v){if(v.type===wn&&t.has("OES_texture_float_linear")===!1&&(v.magFilter===Ne||v.magFilter===Ca||v.magFilter===Jr||v.magFilter===Gn||v.minFilter===Ne||v.minFilter===Ca||v.minFilter===Jr||v.minFilter===Gn)&&Yt("WebGLRenderer: Unable to use linear filtering with floating point textures. OES_texture_float_linear not supported on this device."),i.texParameteri(R,i.TEXTURE_WRAP_S,st[v.wrapS]),i.texParameteri(R,i.TEXTURE_WRAP_T,st[v.wrapT]),(R===i.TEXTURE_3D||R===i.TEXTURE_2D_ARRAY)&&i.texParameteri(R,i.TEXTURE_WRAP_R,st[v.wrapR]),i.texParameteri(R,i.TEXTURE_MAG_FILTER,ot[v.magFilter]),i.texParameteri(R,i.TEXTURE_MIN_FILTER,ot[v.minFilter]),v.compareFunction&&(i.texParameteri(R,i.TEXTURE_COMPARE_MODE,i.COMPARE_REF_TO_TEXTURE),i.texParameteri(R,i.TEXTURE_COMPARE_FUNC,lt[v.compareFunction])),t.has("EXT_texture_filter_anisotropic")===!0){if(v.magFilter===De||v.minFilter!==Jr&&v.minFilter!==Gn||v.type===wn&&t.has("OES_texture_float_linear")===!1)return;if(v.anisotropy>1||n.get(v).__currentAnisotropy){let P=t.get("EXT_texture_filter_anisotropic");i.texParameterf(R,P.TEXTURE_MAX_ANISOTROPY_EXT,Math.min(v.anisotropy,s.getMaxAnisotropy())),n.get(v).__currentAnisotropy=v.anisotropy}}}function bt(R,v){let P=!1;R.__webglInit===void 0&&(R.__webglInit=!0,v.addEventListener("dispose",A));let H=v.source,K=f.get(H);K===void 0&&(K={},f.set(H,K));let ft=J(v);if(ft!==R.__cacheKey){K[ft]===void 0&&(K[ft]={texture:i.createTexture(),usedTimes:0},o.memory.textures++,P=!0),K[ft].usedTimes++;let gt=K[R.__cacheKey];gt!==void 0&&(K[R.__cacheKey].usedTimes--,gt.usedTimes===0&&C(v)),R.__cacheKey=ft,R.__webglTexture=K[ft].texture}return P}function q(R,v,P){return Math.floor(Math.floor(R/P)/v)}function Y(R,v,P,H){let ft=R.updateRanges;if(ft.length===0)e.texSubImage2D(i.TEXTURE_2D,0,0,0,v.width,v.height,P,H,v.data);else{ft.sort((Ut,vt)=>Ut.start-vt.start);let gt=0;for(let Ut=1;Ut<ft.length;Ut++){let vt=ft[gt],xt=ft[Ut],Pt=vt.start+vt.count,Nt=q(xt.start,v.width,4),Zt=q(vt.start,v.width,4);xt.start<=Pt+1&&Nt===Zt&&q(xt.start+xt.count-1,v.width,4)===Nt?vt.count=Math.max(vt.count,xt.start+xt.count-vt.start):(++gt,ft[gt]=xt)}ft.length=gt+1;let Q=e.getParameter(i.UNPACK_ROW_LENGTH),tt=e.getParameter(i.UNPACK_SKIP_PIXELS),yt=e.getParameter(i.UNPACK_SKIP_ROWS);e.pixelStorei(i.UNPACK_ROW_LENGTH,v.width);for(let Ut=0,vt=ft.length;Ut<vt;Ut++){let xt=ft[Ut],Pt=Math.floor(xt.start/4),Nt=Math.ceil(xt.count/4),Zt=Pt%v.width,O=Math.floor(Pt/v.width),Mt=Nt,nt=1;e.pixelStorei(i.UNPACK_SKIP_PIXELS,Zt),e.pixelStorei(i.UNPACK_SKIP_ROWS,O),e.texSubImage2D(i.TEXTURE_2D,0,Zt,O,Mt,nt,P,H,v.data)}R.clearUpdateRanges(),e.pixelStorei(i.UNPACK_ROW_LENGTH,Q),e.pixelStorei(i.UNPACK_SKIP_PIXELS,tt),e.pixelStorei(i.UNPACK_SKIP_ROWS,yt)}}function ct(R,v,P){let H=i.TEXTURE_2D;(v.isDataArrayTexture||v.isCompressedArrayTexture)&&(H=i.TEXTURE_2D_ARRAY),v.isData3DTexture&&(H=i.TEXTURE_3D);let K=bt(R,v),ft=v.source;e.bindTexture(H,R.__webglTexture,i.TEXTURE0+P);let gt=n.get(ft);if(ft.version!==gt.__version||K===!0){if(e.activeTexture(i.TEXTURE0+P),(typeof ImageBitmap<"u"&&v.image instanceof ImageBitmap)===!1){let nt=ie.getPrimaries(ie.workingColorSpace),Et=v.colorSpace===En?null:ie.getPrimaries(v.colorSpace),Ct=v.colorSpace===En||nt===Et?i.NONE:i.BROWSER_DEFAULT_WEBGL;e.pixelStorei(i.UNPACK_FLIP_Y_WEBGL,v.flipY),e.pixelStorei(i.UNPACK_PREMULTIPLY_ALPHA_WEBGL,v.premultiplyAlpha),e.pixelStorei(i.UNPACK_COLORSPACE_CONVERSION_WEBGL,Ct)}e.pixelStorei(i.UNPACK_ALIGNMENT,v.unpackAlignment);let tt=g(v.image,!1,s.maxTextureSize);tt=Gt(v,tt);let yt=r.convert(v.format,v.colorSpace),Ut=r.convert(v.type),vt=x(v.internalFormat,yt,Ut,v.normalized,v.colorSpace,v.isVideoTexture);It(H,v);let xt,Pt=v.mipmaps,Nt=v.isVideoTexture!==!0,Zt=gt.__version===void 0||K===!0,O=ft.dataReady,Mt=S(v,tt);if(v.isDepthTexture)vt=_(v.format===Si,v.type),Zt&&(Nt?e.texStorage2D(i.TEXTURE_2D,1,vt,tt.width,tt.height):e.texImage2D(i.TEXTURE_2D,0,vt,tt.width,tt.height,0,yt,Ut,null));else if(v.isDataTexture)if(Pt.length>0){Nt&&Zt&&e.texStorage2D(i.TEXTURE_2D,Mt,vt,Pt[0].width,Pt[0].height);for(let nt=0,Et=Pt.length;nt<Et;nt++)xt=Pt[nt],Nt?O&&e.texSubImage2D(i.TEXTURE_2D,nt,0,0,xt.width,xt.height,yt,Ut,xt.data):e.texImage2D(i.TEXTURE_2D,nt,vt,xt.width,xt.height,0,yt,Ut,xt.data);v.generateMipmaps=!1}else Nt?(Zt&&e.texStorage2D(i.TEXTURE_2D,Mt,vt,tt.width,tt.height),O&&Y(v,tt,yt,Ut)):e.texImage2D(i.TEXTURE_2D,0,vt,tt.width,tt.height,0,yt,Ut,tt.data);else if(v.isCompressedTexture)if(v.isCompressedArrayTexture){Nt&&Zt&&e.texStorage3D(i.TEXTURE_2D_ARRAY,Mt,vt,Pt[0].width,Pt[0].height,tt.depth);for(let nt=0,Et=Pt.length;nt<Et;nt++)if(xt=Pt[nt],v.format!==pn)if(yt!==null)if(Nt){if(O)if(v.layerUpdates.size>0){let Ct=Zc(xt.width,xt.height,v.format,v.type);for(let pt of v.layerUpdates){let Wt=xt.data.subarray(pt*Ct/xt.data.BYTES_PER_ELEMENT,(pt+1)*Ct/xt.data.BYTES_PER_ELEMENT);e.compressedTexSubImage3D(i.TEXTURE_2D_ARRAY,nt,0,0,pt,xt.width,xt.height,1,yt,Wt)}}else e.compressedTexSubImage3D(i.TEXTURE_2D_ARRAY,nt,0,0,0,xt.width,xt.height,tt.depth,yt,xt.data)}else e.compressedTexImage3D(i.TEXTURE_2D_ARRAY,nt,vt,xt.width,xt.height,tt.depth,0,xt.data,0,0);else Yt("WebGLRenderer: Attempt to load unsupported compressed texture format in .uploadTexture()");else Nt?O&&e.texSubImage3D(i.TEXTURE_2D_ARRAY,nt,0,0,0,xt.width,xt.height,tt.depth,yt,Ut,xt.data):e.texImage3D(i.TEXTURE_2D_ARRAY,nt,vt,xt.width,xt.height,tt.depth,0,yt,Ut,xt.data);v.layerUpdates.size>0&&v.clearLayerUpdates()}else{Nt&&Zt&&e.texStorage2D(i.TEXTURE_2D,Mt,vt,Pt[0].width,Pt[0].height);for(let nt=0,Et=Pt.length;nt<Et;nt++)xt=Pt[nt],v.format!==pn?yt!==null?Nt?O&&e.compressedTexSubImage2D(i.TEXTURE_2D,nt,0,0,xt.width,xt.height,yt,xt.data):e.compressedTexImage2D(i.TEXTURE_2D,nt,vt,xt.width,xt.height,0,xt.data):Yt("WebGLRenderer: Attempt to load unsupported compressed texture format in .uploadTexture()"):Nt?O&&e.texSubImage2D(i.TEXTURE_2D,nt,0,0,xt.width,xt.height,yt,Ut,xt.data):e.texImage2D(i.TEXTURE_2D,nt,vt,xt.width,xt.height,0,yt,Ut,xt.data)}else if(v.isDataArrayTexture)if(Nt){if(Zt&&e.texStorage3D(i.TEXTURE_2D_ARRAY,Mt,vt,tt.width,tt.height,tt.depth),O)if(v.layerUpdates.size>0){let nt=Zc(tt.width,tt.height,v.format,v.type);for(let Et of v.layerUpdates){let Ct=tt.data.subarray(Et*nt/tt.data.BYTES_PER_ELEMENT,(Et+1)*nt/tt.data.BYTES_PER_ELEMENT);e.texSubImage3D(i.TEXTURE_2D_ARRAY,0,0,0,Et,tt.width,tt.height,1,yt,Ut,Ct)}v.clearLayerUpdates()}else e.texSubImage3D(i.TEXTURE_2D_ARRAY,0,0,0,0,tt.width,tt.height,tt.depth,yt,Ut,tt.data)}else e.texImage3D(i.TEXTURE_2D_ARRAY,0,vt,tt.width,tt.height,tt.depth,0,yt,Ut,tt.data);else if(v.isData3DTexture)Nt?(Zt&&e.texStorage3D(i.TEXTURE_3D,Mt,vt,tt.width,tt.height,tt.depth),O&&e.texSubImage3D(i.TEXTURE_3D,0,0,0,0,tt.width,tt.height,tt.depth,yt,Ut,tt.data)):e.texImage3D(i.TEXTURE_3D,0,vt,tt.width,tt.height,tt.depth,0,yt,Ut,tt.data);else if(v.isFramebufferTexture){if(Zt)if(Nt)e.texStorage2D(i.TEXTURE_2D,Mt,vt,tt.width,tt.height);else{let nt=tt.width,Et=tt.height;for(let Ct=0;Ct<Mt;Ct++)e.texImage2D(i.TEXTURE_2D,Ct,vt,nt,Et,0,yt,Ut,null),nt>>=1,Et>>=1}}else if(v.isHTMLTexture){if("texElementImage2D"in i){let nt=i.canvas;if(nt.hasAttribute("layoutsubtree")||nt.setAttribute("layoutsubtree","true"),tt.parentNode!==nt){nt.appendChild(tt),h.add(v),nt.onpaint=Et=>{let Ct=Et.changedElements;for(let pt of h)Ct.includes(pt.image)&&(pt.needsUpdate=!0)},nt.requestPaint();return}if(i.texElementImage2D.length===3)i.texElementImage2D(i.TEXTURE_2D,i.RGBA8,tt);else{let Ct=i.RGBA,pt=i.RGBA,Wt=i.UNSIGNED_BYTE;i.texElementImage2D(i.TEXTURE_2D,0,Ct,pt,Wt,tt)}i.texParameteri(i.TEXTURE_2D,i.TEXTURE_MIN_FILTER,i.LINEAR),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_WRAP_S,i.CLAMP_TO_EDGE),i.texParameteri(i.TEXTURE_2D,i.TEXTURE_WRAP_T,i.CLAMP_TO_EDGE)}}else if(Pt.length>0){if(Nt&&Zt){let nt=qt(Pt[0]);e.texStorage2D(i.TEXTURE_2D,Mt,vt,nt.width,nt.height)}for(let nt=0,Et=Pt.length;nt<Et;nt++)xt=Pt[nt],Nt?O&&e.texSubImage2D(i.TEXTURE_2D,nt,0,0,yt,Ut,xt):e.texImage2D(i.TEXTURE_2D,nt,vt,yt,Ut,xt);v.generateMipmaps=!1}else if(Nt){if(Zt){let nt=qt(tt);e.texStorage2D(i.TEXTURE_2D,Mt,vt,nt.width,nt.height)}O&&e.texSubImage2D(i.TEXTURE_2D,0,0,0,yt,Ut,tt)}else e.texImage2D(i.TEXTURE_2D,0,vt,yt,Ut,tt);p(v)&&M(H),gt.__version=ft.version,v.onUpdate&&v.onUpdate(v)}R.__version=v.version}function mt(R,v,P){if(v.image.length!==6)return;let H=bt(R,v),K=v.source;e.bindTexture(i.TEXTURE_CUBE_MAP,R.__webglTexture,i.TEXTURE0+P);let ft=n.get(K);if(K.version!==ft.__version||H===!0){e.activeTexture(i.TEXTURE0+P);let gt=ie.getPrimaries(ie.workingColorSpace),Q=v.colorSpace===En?null:ie.getPrimaries(v.colorSpace),tt=v.colorSpace===En||gt===Q?i.NONE:i.BROWSER_DEFAULT_WEBGL;e.pixelStorei(i.UNPACK_FLIP_Y_WEBGL,v.flipY),e.pixelStorei(i.UNPACK_PREMULTIPLY_ALPHA_WEBGL,v.premultiplyAlpha),e.pixelStorei(i.UNPACK_ALIGNMENT,v.unpackAlignment),e.pixelStorei(i.UNPACK_COLORSPACE_CONVERSION_WEBGL,tt);let yt=v.isCompressedTexture||v.image[0].isCompressedTexture,Ut=v.image[0]&&v.image[0].isDataTexture,vt=[];for(let pt=0;pt<6;pt++)!yt&&!Ut?vt[pt]=g(v.image[pt],!0,s.maxCubemapSize):vt[pt]=Ut?v.image[pt].image:v.image[pt],vt[pt]=Gt(v,vt[pt]);let xt=vt[0],Pt=r.convert(v.format,v.colorSpace),Nt=r.convert(v.type),Zt=x(v.internalFormat,Pt,Nt,v.normalized,v.colorSpace),O=v.isVideoTexture!==!0,Mt=ft.__version===void 0||H===!0,nt=K.dataReady,Et=S(v,xt);It(i.TEXTURE_CUBE_MAP,v);let Ct;if(yt){O&&Mt&&e.texStorage2D(i.TEXTURE_CUBE_MAP,Et,Zt,xt.width,xt.height);for(let pt=0;pt<6;pt++){Ct=vt[pt].mipmaps;for(let Wt=0;Wt<Ct.length;Wt++){let zt=Ct[Wt];v.format!==pn?Pt!==null?O?nt&&e.compressedTexSubImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,Wt,0,0,zt.width,zt.height,Pt,zt.data):e.compressedTexImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,Wt,Zt,zt.width,zt.height,0,zt.data):Yt("WebGLRenderer: Attempt to load unsupported compressed texture format in .setTextureCube()"):O?nt&&e.texSubImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,Wt,0,0,zt.width,zt.height,Pt,Nt,zt.data):e.texImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,Wt,Zt,zt.width,zt.height,0,Pt,Nt,zt.data)}}}else{if(Ct=v.mipmaps,O&&Mt){Ct.length>0&&Et++;let pt=qt(vt[0]);e.texStorage2D(i.TEXTURE_CUBE_MAP,Et,Zt,pt.width,pt.height)}for(let pt=0;pt<6;pt++)if(Ut){O?nt&&e.texSubImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,0,0,0,vt[pt].width,vt[pt].height,Pt,Nt,vt[pt].data):e.texImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,0,Zt,vt[pt].width,vt[pt].height,0,Pt,Nt,vt[pt].data);for(let Wt=0;Wt<Ct.length;Wt++){let ye=Ct[Wt].image[pt].image;O?nt&&e.texSubImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,Wt+1,0,0,ye.width,ye.height,Pt,Nt,ye.data):e.texImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,Wt+1,Zt,ye.width,ye.height,0,Pt,Nt,ye.data)}}else{O?nt&&e.texSubImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,0,0,0,Pt,Nt,vt[pt]):e.texImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,0,Zt,Pt,Nt,vt[pt]);for(let Wt=0;Wt<Ct.length;Wt++){let zt=Ct[Wt];O?nt&&e.texSubImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,Wt+1,0,0,Pt,Nt,zt.image[pt]):e.texImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+pt,Wt+1,Zt,Pt,Nt,zt.image[pt])}}}p(v)&&M(i.TEXTURE_CUBE_MAP),ft.__version=K.version,v.onUpdate&&v.onUpdate(v)}R.__version=v.version}function et(R,v,P,H,K,ft){let gt=r.convert(P.format,P.colorSpace),Q=r.convert(P.type),tt=x(P.internalFormat,gt,Q,P.normalized,P.colorSpace),yt=n.get(v),Ut=n.get(P);if(Ut.__renderTarget=v,!yt.__hasExternalTextures){let vt=Math.max(1,v.width>>ft),xt=Math.max(1,v.height>>ft);K===i.TEXTURE_3D||K===i.TEXTURE_2D_ARRAY?e.texImage3D(K,ft,tt,vt,xt,v.depth,0,gt,Q,null):e.texImage2D(K,ft,tt,vt,xt,0,gt,Q,null)}e.bindFramebuffer(i.FRAMEBUFFER,R),Vt(v)?a.framebufferTexture2DMultisampleEXT(i.FRAMEBUFFER,H,K,Ut.__webglTexture,0,Ft(v)):(K===i.TEXTURE_2D||K>=i.TEXTURE_CUBE_MAP_POSITIVE_X&&K<=i.TEXTURE_CUBE_MAP_NEGATIVE_Z)&&i.framebufferTexture2D(i.FRAMEBUFFER,H,K,Ut.__webglTexture,ft),e.bindFramebuffer(i.FRAMEBUFFER,null)}function _t(R,v,P){if(i.bindRenderbuffer(i.RENDERBUFFER,R),v.depthBuffer){let H=v.depthTexture,K=H&&H.isDepthTexture?H.type:null,ft=_(v.stencilBuffer,K),gt=v.stencilBuffer?i.DEPTH_STENCIL_ATTACHMENT:i.DEPTH_ATTACHMENT;Vt(v)?a.renderbufferStorageMultisampleEXT(i.RENDERBUFFER,Ft(v),ft,v.width,v.height):P?i.renderbufferStorageMultisample(i.RENDERBUFFER,Ft(v),ft,v.width,v.height):i.renderbufferStorage(i.RENDERBUFFER,ft,v.width,v.height),i.framebufferRenderbuffer(i.FRAMEBUFFER,gt,i.RENDERBUFFER,R)}else{let H=v.textures;for(let K=0;K<H.length;K++){let ft=H[K],gt=r.convert(ft.format,ft.colorSpace),Q=r.convert(ft.type),tt=x(ft.internalFormat,gt,Q,ft.normalized,ft.colorSpace);Vt(v)?a.renderbufferStorageMultisampleEXT(i.RENDERBUFFER,Ft(v),tt,v.width,v.height):P?i.renderbufferStorageMultisample(i.RENDERBUFFER,Ft(v),tt,v.width,v.height):i.renderbufferStorage(i.RENDERBUFFER,tt,v.width,v.height)}}i.bindRenderbuffer(i.RENDERBUFFER,null)}function Ht(R,v,P){let H=v.isWebGLCubeRenderTarget===!0;if(e.bindFramebuffer(i.FRAMEBUFFER,R),!(v.depthTexture&&v.depthTexture.isDepthTexture))throw new Error("THREE.WebGLTextures: renderTarget.depthTexture must be an instance of THREE.DepthTexture.");let K=n.get(v.depthTexture);if(K.__renderTarget=v,(!K.__webglTexture||v.depthTexture.image.width!==v.width||v.depthTexture.image.height!==v.height)&&(v.depthTexture.image.width=v.width,v.depthTexture.image.height=v.height,v.depthTexture.needsUpdate=!0),H){if(K.__webglInit===void 0&&(K.__webglInit=!0,v.depthTexture.addEventListener("dispose",A)),K.__webglTexture===void 0){K.__webglTexture=i.createTexture(),e.bindTexture(i.TEXTURE_CUBE_MAP,K.__webglTexture),It(i.TEXTURE_CUBE_MAP,v.depthTexture);let yt=r.convert(v.depthTexture.format),Ut=r.convert(v.depthTexture.type),vt;v.depthTexture.format===Dn?vt=i.DEPTH_COMPONENT24:v.depthTexture.format===Si&&(vt=i.DEPTH24_STENCIL8);for(let xt=0;xt<6;xt++)i.texImage2D(i.TEXTURE_CUBE_MAP_POSITIVE_X+xt,0,vt,v.width,v.height,0,yt,Ut,null)}}else rt(v.depthTexture,0);let ft=K.__webglTexture,gt=Ft(v),Q=H?i.TEXTURE_CUBE_MAP_POSITIVE_X+P:i.TEXTURE_2D,tt=v.depthTexture.format===Si?i.DEPTH_STENCIL_ATTACHMENT:i.DEPTH_ATTACHMENT;if(v.depthTexture.format===Dn)Vt(v)?a.framebufferTexture2DMultisampleEXT(i.FRAMEBUFFER,tt,Q,ft,0,gt):i.framebufferTexture2D(i.FRAMEBUFFER,tt,Q,ft,0);else if(v.depthTexture.format===Si)Vt(v)?a.framebufferTexture2DMultisampleEXT(i.FRAMEBUFFER,tt,Q,ft,0,gt):i.framebufferTexture2D(i.FRAMEBUFFER,tt,Q,ft,0);else throw new Error("THREE.WebGLTextures: Unknown depthTexture format.")}function G(R){let v=n.get(R),P=R.isWebGLCubeRenderTarget===!0;if(v.__boundDepthTexture!==R.depthTexture){let H=R.depthTexture;if(v.__depthDisposeCallback&&v.__depthDisposeCallback(),H){let K=()=>{delete v.__boundDepthTexture,delete v.__depthDisposeCallback,H.removeEventListener("dispose",K)};H.addEventListener("dispose",K),v.__depthDisposeCallback=K}v.__boundDepthTexture=H}if(R.depthTexture&&!v.__autoAllocateDepthBuffer)if(P)for(let H=0;H<6;H++)Ht(v.__webglFramebuffer[H],R,H);else{let H=R.texture.mipmaps;H&&H.length>0?Ht(v.__webglFramebuffer[0],R,0):Ht(v.__webglFramebuffer,R,0)}else if(P){v.__webglDepthbuffer=[];for(let H=0;H<6;H++)if(e.bindFramebuffer(i.FRAMEBUFFER,v.__webglFramebuffer[H]),v.__webglDepthbuffer[H]===void 0)v.__webglDepthbuffer[H]=i.createRenderbuffer(),_t(v.__webglDepthbuffer[H],R,!1);else{let K=R.stencilBuffer?i.DEPTH_STENCIL_ATTACHMENT:i.DEPTH_ATTACHMENT,ft=v.__webglDepthbuffer[H];i.bindRenderbuffer(i.RENDERBUFFER,ft),i.framebufferRenderbuffer(i.FRAMEBUFFER,K,i.RENDERBUFFER,ft)}}else{let H=R.texture.mipmaps;if(H&&H.length>0?e.bindFramebuffer(i.FRAMEBUFFER,v.__webglFramebuffer[0]):e.bindFramebuffer(i.FRAMEBUFFER,v.__webglFramebuffer),v.__webglDepthbuffer===void 0)v.__webglDepthbuffer=i.createRenderbuffer(),_t(v.__webglDepthbuffer,R,!1);else{let K=R.stencilBuffer?i.DEPTH_STENCIL_ATTACHMENT:i.DEPTH_ATTACHMENT,ft=v.__webglDepthbuffer;i.bindRenderbuffer(i.RENDERBUFFER,ft),i.framebufferRenderbuffer(i.FRAMEBUFFER,K,i.RENDERBUFFER,ft)}}e.bindFramebuffer(i.FRAMEBUFFER,null)}function it(R,v,P){let H=n.get(R);v!==void 0&&et(H.__webglFramebuffer,R,R.texture,i.COLOR_ATTACHMENT0,i.TEXTURE_2D,0),P!==void 0&&G(R)}function ut(R){let v=R.texture,P=n.get(R),H=n.get(v);R.addEventListener("dispose",b);let K=R.textures,ft=R.isWebGLCubeRenderTarget===!0,gt=K.length>1;if(gt||(H.__webglTexture===void 0&&(H.__webglTexture=i.createTexture()),H.__version=v.version,o.memory.textures++),ft){P.__webglFramebuffer=[];for(let Q=0;Q<6;Q++)if(v.mipmaps&&v.mipmaps.length>0){P.__webglFramebuffer[Q]=[];for(let tt=0;tt<v.mipmaps.length;tt++)P.__webglFramebuffer[Q][tt]=i.createFramebuffer()}else P.__webglFramebuffer[Q]=i.createFramebuffer()}else{if(v.mipmaps&&v.mipmaps.length>0){P.__webglFramebuffer=[];for(let Q=0;Q<v.mipmaps.length;Q++)P.__webglFramebuffer[Q]=i.createFramebuffer()}else P.__webglFramebuffer=i.createFramebuffer();if(gt)for(let Q=0,tt=K.length;Q<tt;Q++){let yt=n.get(K[Q]);yt.__webglTexture===void 0&&(yt.__webglTexture=i.createTexture(),o.memory.textures++)}if(R.samples>0&&Vt(R)===!1){P.__webglMultisampledFramebuffer=i.createFramebuffer(),P.__webglColorRenderbuffer=[],e.bindFramebuffer(i.FRAMEBUFFER,P.__webglMultisampledFramebuffer);for(let Q=0;Q<K.length;Q++){let tt=K[Q];P.__webglColorRenderbuffer[Q]=i.createRenderbuffer(),i.bindRenderbuffer(i.RENDERBUFFER,P.__webglColorRenderbuffer[Q]);let yt=r.convert(tt.format,tt.colorSpace),Ut=r.convert(tt.type),vt=x(tt.internalFormat,yt,Ut,tt.normalized,tt.colorSpace,R.isXRRenderTarget===!0),xt=Ft(R);i.renderbufferStorageMultisample(i.RENDERBUFFER,xt,vt,R.width,R.height),i.framebufferRenderbuffer(i.FRAMEBUFFER,i.COLOR_ATTACHMENT0+Q,i.RENDERBUFFER,P.__webglColorRenderbuffer[Q])}i.bindRenderbuffer(i.RENDERBUFFER,null),R.depthBuffer&&(P.__webglDepthRenderbuffer=i.createRenderbuffer(),_t(P.__webglDepthRenderbuffer,R,!0)),e.bindFramebuffer(i.FRAMEBUFFER,null)}}if(ft){e.bindTexture(i.TEXTURE_CUBE_MAP,H.__webglTexture),It(i.TEXTURE_CUBE_MAP,v);for(let Q=0;Q<6;Q++)if(v.mipmaps&&v.mipmaps.length>0)for(let tt=0;tt<v.mipmaps.length;tt++)et(P.__webglFramebuffer[Q][tt],R,v,i.COLOR_ATTACHMENT0,i.TEXTURE_CUBE_MAP_POSITIVE_X+Q,tt);else et(P.__webglFramebuffer[Q],R,v,i.COLOR_ATTACHMENT0,i.TEXTURE_CUBE_MAP_POSITIVE_X+Q,0);p(v)&&M(i.TEXTURE_CUBE_MAP),e.unbindTexture()}else if(gt){for(let Q=0,tt=K.length;Q<tt;Q++){let yt=K[Q],Ut=n.get(yt),vt=i.TEXTURE_2D;(R.isWebGL3DRenderTarget||R.isWebGLArrayRenderTarget)&&(vt=R.isWebGL3DRenderTarget?i.TEXTURE_3D:i.TEXTURE_2D_ARRAY),e.bindTexture(vt,Ut.__webglTexture),It(vt,yt),et(P.__webglFramebuffer,R,yt,i.COLOR_ATTACHMENT0+Q,vt,0),p(yt)&&M(vt)}e.unbindTexture()}else{let Q=i.TEXTURE_2D;if((R.isWebGL3DRenderTarget||R.isWebGLArrayRenderTarget)&&(Q=R.isWebGL3DRenderTarget?i.TEXTURE_3D:i.TEXTURE_2D_ARRAY),e.bindTexture(Q,H.__webglTexture),It(Q,v),v.mipmaps&&v.mipmaps.length>0)for(let tt=0;tt<v.mipmaps.length;tt++)et(P.__webglFramebuffer[tt],R,v,i.COLOR_ATTACHMENT0,Q,tt);else et(P.__webglFramebuffer,R,v,i.COLOR_ATTACHMENT0,Q,0);p(v)&&M(Q),e.unbindTexture()}R.depthBuffer&&G(R)}function ht(R){let v=R.textures;for(let P=0,H=v.length;P<H;P++){let K=v[P];if(p(K)){let ft=E(R),gt=n.get(K).__webglTexture;e.bindTexture(ft,gt),M(ft),e.unbindTexture()}}}let dt=[],At=[];function St(R){if(R.samples>0){if(Vt(R)===!1){let v=R.textures,P=R.width,H=R.height,K=i.COLOR_BUFFER_BIT,ft=R.stencilBuffer?i.DEPTH_STENCIL_ATTACHMENT:i.DEPTH_ATTACHMENT,gt=n.get(R),Q=v.length>1;if(Q)for(let yt=0;yt<v.length;yt++)e.bindFramebuffer(i.FRAMEBUFFER,gt.__webglMultisampledFramebuffer),i.framebufferRenderbuffer(i.FRAMEBUFFER,i.COLOR_ATTACHMENT0+yt,i.RENDERBUFFER,null),e.bindFramebuffer(i.FRAMEBUFFER,gt.__webglFramebuffer),i.framebufferTexture2D(i.DRAW_FRAMEBUFFER,i.COLOR_ATTACHMENT0+yt,i.TEXTURE_2D,null,0);e.bindFramebuffer(i.READ_FRAMEBUFFER,gt.__webglMultisampledFramebuffer);let tt=R.texture.mipmaps;tt&&tt.length>0?e.bindFramebuffer(i.DRAW_FRAMEBUFFER,gt.__webglFramebuffer[0]):e.bindFramebuffer(i.DRAW_FRAMEBUFFER,gt.__webglFramebuffer);for(let yt=0;yt<v.length;yt++){if(R.resolveDepthBuffer&&(R.depthBuffer&&(K|=i.DEPTH_BUFFER_BIT),R.stencilBuffer&&R.resolveStencilBuffer&&(K|=i.STENCIL_BUFFER_BIT)),Q){i.framebufferRenderbuffer(i.READ_FRAMEBUFFER,i.COLOR_ATTACHMENT0,i.RENDERBUFFER,gt.__webglColorRenderbuffer[yt]);let Ut=n.get(v[yt]).__webglTexture;i.framebufferTexture2D(i.DRAW_FRAMEBUFFER,i.COLOR_ATTACHMENT0,i.TEXTURE_2D,Ut,0)}i.blitFramebuffer(0,0,P,H,0,0,P,H,K,i.NEAREST),l===!0&&(dt.length=0,At.length=0,dt.push(i.COLOR_ATTACHMENT0+yt),R.depthBuffer&&R.storeMultisampledDepthBuffer===!1&&(dt.push(ft),At.push(ft),i.invalidateFramebuffer(i.DRAW_FRAMEBUFFER,At)),i.invalidateFramebuffer(i.READ_FRAMEBUFFER,dt))}if(e.bindFramebuffer(i.READ_FRAMEBUFFER,null),e.bindFramebuffer(i.DRAW_FRAMEBUFFER,null),Q)for(let yt=0;yt<v.length;yt++){e.bindFramebuffer(i.FRAMEBUFFER,gt.__webglMultisampledFramebuffer),i.framebufferRenderbuffer(i.FRAMEBUFFER,i.COLOR_ATTACHMENT0+yt,i.RENDERBUFFER,gt.__webglColorRenderbuffer[yt]);let Ut=n.get(v[yt]).__webglTexture;e.bindFramebuffer(i.FRAMEBUFFER,gt.__webglFramebuffer),i.framebufferTexture2D(i.DRAW_FRAMEBUFFER,i.COLOR_ATTACHMENT0+yt,i.TEXTURE_2D,Ut,0)}e.bindFramebuffer(i.DRAW_FRAMEBUFFER,gt.__webglMultisampledFramebuffer)}else if(R.depthBuffer&&R.storeMultisampledDepthBuffer===!1&&l){let v=R.stencilBuffer?i.DEPTH_STENCIL_ATTACHMENT:i.DEPTH_ATTACHMENT;i.invalidateFramebuffer(i.DRAW_FRAMEBUFFER,[v])}}}function Ft(R){return Math.min(s.maxSamples,R.samples)}function Vt(R){let v=n.get(R);return R.samples>0&&t.has("WEBGL_multisampled_render_to_texture")===!0&&v.__useRenderToTexture!==!1}function D(R){let v=o.render.frame;d.get(R)!==v&&(d.set(R,v),R.update())}function Gt(R,v){let P=R.colorSpace,H=R.format,K=R.type;return R.isCompressedTexture===!0||R.isVideoTexture===!0||P!==dr&&P!==En&&(ie.getTransfer(P)===he?(H!==pn||K!==en)&&Yt("WebGLTextures: sRGB encoded textures have to use RGBAFormat and UnsignedByteType."):$t("WebGLTextures: Unsupported texture color space:",P)),v}function qt(R){return typeof HTMLImageElement<"u"&&R instanceof HTMLImageElement?(c.width=R.naturalWidth||R.width,c.height=R.naturalHeight||R.height):typeof VideoFrame<"u"&&R instanceof VideoFrame?(c.width=R.displayWidth,c.height=R.displayHeight):(c.width=R.width,c.height=R.height),c}this.allocateTextureUnit=$,this.resetTextureUnits=z,this.getTextureUnits=L,this.setTextureUnits=V,this.setTexture2D=rt,this.setTexture2DArray=k,this.setTexture3D=Z,this.setTextureCube=U,this.rebindTextures=it,this.setupRenderTarget=ut,this.updateRenderTargetMipmap=ht,this.updateMultisampleRenderTarget=St,this.setupDepthRenderbuffer=G,this.setupFrameBufferTexture=et,this.useMultisampledRTT=Vt,this.isReversedDepthBuffer=function(){return e.buffers.depth.getReversed()}}function ix(i,t){function e(n,s=En){let r,o=ie.getTransfer(s);if(n===en)return i.UNSIGNED_BYTE;if(n===Pa)return i.UNSIGNED_SHORT_4_4_4_4;if(n===La)return i.UNSIGNED_SHORT_5_5_5_1;if(n===Bc)return i.UNSIGNED_INT_5_9_9_9_REV;if(n===Oc)return i.UNSIGNED_INT_10F_11F_11F_REV;if(n===Nc)return i.BYTE;if(n===Fc)return i.SHORT;if(n===Os)return i.UNSIGNED_SHORT;if(n===Ia)return i.INT;if(n===Sn)return i.UNSIGNED_INT;if(n===wn)return i.FLOAT;if(n===Be)return i.HALF_FLOAT;if(n===zc)return i.ALPHA;if(n===kc)return i.RGB;if(n===pn)return i.RGBA;if(n===Dn)return i.DEPTH_COMPONENT;if(n===Si)return i.DEPTH_STENCIL;if(n===Hc)return i.RED;if(n===Da)return i.RED_INTEGER;if(n===wi)return i.RG;if(n===Ua)return i.RG_INTEGER;if(n===Na)return i.RGBA_INTEGER;if(n===Kr||n===jr||n===Qr||n===to)if(o===he)if(r=t.get("WEBGL_compressed_texture_s3tc_srgb"),r!==null){if(n===Kr)return r.COMPRESSED_SRGB_S3TC_DXT1_EXT;if(n===jr)return r.COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT;if(n===Qr)return r.COMPRESSED_SRGB_ALPHA_S3TC_DXT3_EXT;if(n===to)return r.COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT}else return null;else if(r=t.get("WEBGL_compressed_texture_s3tc"),r!==null){if(n===Kr)return r.COMPRESSED_RGB_S3TC_DXT1_EXT;if(n===jr)return r.COMPRESSED_RGBA_S3TC_DXT1_EXT;if(n===Qr)return r.COMPRESSED_RGBA_S3TC_DXT3_EXT;if(n===to)return r.COMPRESSED_RGBA_S3TC_DXT5_EXT}else return null;if(n===Fa||n===Ba||n===Oa||n===za)if(r=t.get("WEBGL_compressed_texture_pvrtc"),r!==null){if(n===Fa)return r.COMPRESSED_RGB_PVRTC_4BPPV1_IMG;if(n===Ba)return r.COMPRESSED_RGB_PVRTC_2BPPV1_IMG;if(n===Oa)return r.COMPRESSED_RGBA_PVRTC_4BPPV1_IMG;if(n===za)return r.COMPRESSED_RGBA_PVRTC_2BPPV1_IMG}else return null;if(n===ka||n===Ha||n===Va||n===Ga||n===Wa||n===eo||n===Xa)if(r=t.get("WEBGL_compressed_texture_etc"),r!==null){if(n===ka||n===Ha)return o===he?r.COMPRESSED_SRGB8_ETC2:r.COMPRESSED_RGB8_ETC2;if(n===Va)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ETC2_EAC:r.COMPRESSED_RGBA8_ETC2_EAC;if(n===Ga)return r.COMPRESSED_R11_EAC;if(n===Wa)return r.COMPRESSED_SIGNED_R11_EAC;if(n===eo)return r.COMPRESSED_RG11_EAC;if(n===Xa)return r.COMPRESSED_SIGNED_RG11_EAC}else return null;if(n===qa||n===Ya||n===$a||n===Za||n===Ja||n===Ka||n===ja||n===Qa||n===tl||n===el||n===nl||n===il||n===sl||n===rl)if(r=t.get("WEBGL_compressed_texture_astc"),r!==null){if(n===qa)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR:r.COMPRESSED_RGBA_ASTC_4x4_KHR;if(n===Ya)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_5x4_KHR:r.COMPRESSED_RGBA_ASTC_5x4_KHR;if(n===$a)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_5x5_KHR:r.COMPRESSED_RGBA_ASTC_5x5_KHR;if(n===Za)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_6x5_KHR:r.COMPRESSED_RGBA_ASTC_6x5_KHR;if(n===Ja)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_6x6_KHR:r.COMPRESSED_RGBA_ASTC_6x6_KHR;if(n===Ka)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_8x5_KHR:r.COMPRESSED_RGBA_ASTC_8x5_KHR;if(n===ja)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_8x6_KHR:r.COMPRESSED_RGBA_ASTC_8x6_KHR;if(n===Qa)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_8x8_KHR:r.COMPRESSED_RGBA_ASTC_8x8_KHR;if(n===tl)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_10x5_KHR:r.COMPRESSED_RGBA_ASTC_10x5_KHR;if(n===el)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_10x6_KHR:r.COMPRESSED_RGBA_ASTC_10x6_KHR;if(n===nl)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_10x8_KHR:r.COMPRESSED_RGBA_ASTC_10x8_KHR;if(n===il)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_10x10_KHR:r.COMPRESSED_RGBA_ASTC_10x10_KHR;if(n===sl)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_12x10_KHR:r.COMPRESSED_RGBA_ASTC_12x10_KHR;if(n===rl)return o===he?r.COMPRESSED_SRGB8_ALPHA8_ASTC_12x12_KHR:r.COMPRESSED_RGBA_ASTC_12x12_KHR}else return null;if(n===ol||n===al||n===ll)if(r=t.get("EXT_texture_compression_bptc"),r!==null){if(n===ol)return o===he?r.COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT:r.COMPRESSED_RGBA_BPTC_UNORM_EXT;if(n===al)return r.COMPRESSED_RGB_BPTC_SIGNED_FLOAT_EXT;if(n===ll)return r.COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT_EXT}else return null;if(n===cl||n===ul||n===no||n===hl)if(r=t.get("EXT_texture_compression_rgtc"),r!==null){if(n===cl)return r.COMPRESSED_RED_RGTC1_EXT;if(n===ul)return r.COMPRESSED_SIGNED_RED_RGTC1_EXT;if(n===no)return r.COMPRESSED_RED_GREEN_RGTC2_EXT;if(n===hl)return r.COMPRESSED_SIGNED_RED_GREEN_RGTC2_EXT}else return null;return n===zs?i.UNSIGNED_INT_24_8:i[n]!==void 0?i[n]:null}return{convert:e}}var sx=`
void main() {

	gl_Position = vec4( position, 1.0 );

}`,rx=`
uniform sampler2DArray depthColor;
uniform float depthWidth;
uniform float depthHeight;

void main() {

	vec2 coord = vec2( gl_FragCoord.x / depthWidth, gl_FragCoord.y / depthHeight );

	if ( coord.x >= 1.0 ) {

		gl_FragDepth = texture( depthColor, vec3( coord.x - 1.0, coord.y, 1 ) ).r;

	} else {

		gl_FragDepth = texture( depthColor, vec3( coord.x, coord.y, 0 ) ).r;

	}

}`,c0=class{constructor(){this.texture=null,this.mesh=null,this.depthNear=0,this.depthFar=0}init(t,e){if(this.texture===null){let n=new br(t.texture);(t.depthNear!==e.depthNear||t.depthFar!==e.depthFar)&&(this.depthNear=t.depthNear,this.depthFar=t.depthFar),this.texture=n}}getMesh(t){if(this.texture!==null&&this.mesh===null){let e=t.cameras[0].viewport,n=new pe({vertexShader:sx,fragmentShader:rx,uniforms:{depthColor:{value:this.texture},depthWidth:{value:e.z},depthHeight:{value:e.w}}});this.mesh=new se(new si(20,20),n)}return this.mesh}reset(){this.texture=null,this.mesh=null}getDepthTexture(){return this.texture}},u0=class extends Un{constructor(t,e){super();let n=this,s=null,r=1,o=null,a="local-floor",l=1,c=null,d=null,h=null,u=null,f=null,m=null,y=typeof XRWebGLBinding<"u",g=new c0,p={},M=e.getContextAttributes(),E=null,x=null,_=[],S=[],A=new at,b=null,T=null,C=new Je;C.viewport=new oe;let N=new Je;N.viewport=new oe;let F=[C,N],z=new Ta,L=null,V=null;this.cameraAutoUpdate=!0,this.enabled=!1,this.isPresenting=!1,this.getController=function(q){let Y=_[q];return Y===void 0&&(Y=new Ms,_[q]=Y),Y.getTargetRaySpace()},this.getControllerGrip=function(q){let Y=_[q];return Y===void 0&&(Y=new Ms,_[q]=Y),Y.getGripSpace()},this.getHand=function(q){let Y=_[q];return Y===void 0&&(Y=new Ms,_[q]=Y),Y.getHandSpace()};function $(q){let Y=S.indexOf(q.inputSource);if(Y===-1)return;let ct=_[Y];ct!==void 0&&(ct.update(q.inputSource,q.frame,c||o),ct.dispatchEvent({type:q.type,data:q.inputSource}))}function J(){s.removeEventListener("select",$),s.removeEventListener("selectstart",$),s.removeEventListener("selectend",$),s.removeEventListener("squeeze",$),s.removeEventListener("squeezestart",$),s.removeEventListener("squeezeend",$),s.removeEventListener("end",J),s.removeEventListener("inputsourceschange",rt);for(let q=0;q<_.length;q++){let Y=S[q];Y!==null&&(S[q]=null,_[q].disconnect(Y))}L=null,V=null,g.reset();for(let q in p)delete p[q];if(t.setRenderTarget(E),f=null,u=null,h=null,s=null,x=null,bt.stop(),n.isPresenting=!1,t.setPixelRatio(b),t.setSize(A.width,A.height,!1),T!==null){let q=T.camera;q.fov=T.fov,q.zoom=T.zoom,q.updateProjectionMatrix(),T=null}n.dispatchEvent({type:"sessionend"})}this.setFramebufferScaleFactor=function(q){r=q,n.isPresenting===!0&&Yt("WebXRManager: Cannot change framebuffer scale while presenting.")},this.setReferenceSpaceType=function(q){a=q,n.isPresenting===!0&&Yt("WebXRManager: Cannot change reference space type while presenting.")},this.getReferenceSpace=function(){return c||o},this.setReferenceSpace=function(q){c=q},this.getBaseLayer=function(){return u!==null?u:f},this.getBinding=function(){return h===null&&y&&(h=new XRWebGLBinding(s,e)),h},this.getFrame=function(){return m},this.getSession=function(){return s},this.setSession=async function(q){if(s=q,s!==null){if(E=t.getRenderTarget(),s.addEventListener("select",$),s.addEventListener("selectstart",$),s.addEventListener("selectend",$),s.addEventListener("squeeze",$),s.addEventListener("squeezestart",$),s.addEventListener("squeezeend",$),s.addEventListener("end",J),s.addEventListener("inputsourceschange",rt),M.xrCompatible!==!0&&await e.makeXRCompatible(),b=t.getPixelRatio(),t.getSize(A),y&&"createProjectionLayer"in XRWebGLBinding.prototype){let ct=null,mt=null,et=null;M.depth&&(et=M.stencil?e.DEPTH24_STENCIL8:e.DEPTH_COMPONENT24,ct=M.stencil?Si:Dn,mt=M.stencil?zs:Sn);let _t={colorFormat:e.RGBA8,depthFormat:et,scaleFactor:r};h=this.getBinding(),u=h.createProjectionLayer(_t),s.updateRenderState({layers:[u]}),t.setPixelRatio(1),t.setSize(u.textureWidth,u.textureHeight,!1),x=new Te(u.textureWidth,u.textureHeight,{format:pn,type:en,depthTexture:new mi(u.textureWidth,u.textureHeight,mt,void 0,void 0,void 0,void 0,void 0,void 0,ct),stencilBuffer:M.stencil,colorSpace:t.outputColorSpace,samples:M.antialias?4:0,resolveDepthBuffer:u.ignoreDepthValues===!1,resolveStencilBuffer:u.ignoreDepthValues===!1,storeMultisampledDepthBuffer:u.ignoreDepthValues===!1,storeMultisampledStencilBuffer:u.ignoreDepthValues===!1})}else{let ct={antialias:M.antialias,alpha:!0,depth:M.depth,stencil:M.stencil,framebufferScaleFactor:r};f=new XRWebGLLayer(s,e,ct),s.updateRenderState({baseLayer:f}),t.setPixelRatio(1),t.setSize(f.framebufferWidth,f.framebufferHeight,!1),x=new Te(f.framebufferWidth,f.framebufferHeight,{format:pn,type:en,colorSpace:t.outputColorSpace,stencilBuffer:M.stencil,resolveDepthBuffer:f.ignoreDepthValues===!1,resolveStencilBuffer:f.ignoreDepthValues===!1,storeMultisampledDepthBuffer:f.ignoreDepthValues===!1,storeMultisampledStencilBuffer:f.ignoreDepthValues===!1})}x.isXRRenderTarget=!0,this.setFoveation(l),c=null,o=await s.requestReferenceSpace(a),bt.setContext(s),bt.start(),n.isPresenting=!0,n.dispatchEvent({type:"sessionstart"})}},this.getEnvironmentBlendMode=function(){if(s!==null)return s.environmentBlendMode},this.getDepthTexture=function(){return g.getDepthTexture()};function rt(q){for(let Y=0;Y<q.removed.length;Y++){let ct=q.removed[Y],mt=S.indexOf(ct);mt>=0&&(S[mt]=null,_[mt].disconnect(ct))}for(let Y=0;Y<q.added.length;Y++){let ct=q.added[Y],mt=S.indexOf(ct);if(mt===-1){for(let _t=0;_t<_.length;_t++)if(_t>=S.length){S.push(ct),mt=_t;break}else if(S[_t]===null){S[_t]=ct,mt=_t;break}if(mt===-1)break}let et=_[mt];et&&et.connect(ct)}}let k=new I,Z=new I;function U(q,Y,ct){k.setFromMatrixPosition(Y.matrixWorld),Z.setFromMatrixPosition(ct.matrixWorld);let mt=k.distanceTo(Z),et=Y.projectionMatrix.elements,_t=ct.projectionMatrix.elements,Ht=et[14]/(et[10]-1),G=et[14]/(et[10]+1),it=(et[9]+1)/et[5],ut=(et[9]-1)/et[5],ht=(et[8]-1)/et[0],dt=(_t[8]+1)/_t[0],At=Ht*ht,St=Ht*dt,Ft=mt/(-ht+dt),Vt=Ft*-ht;if(Y.matrixWorld.decompose(q.position,q.quaternion,q.scale),q.translateX(Vt),q.translateZ(Ft),q.matrixWorld.compose(q.position,q.quaternion,q.scale),q.matrixWorldInverse.copy(q.matrixWorld).invert(),et[10]===-1)q.projectionMatrix.copy(Y.projectionMatrix),q.projectionMatrixInverse.copy(Y.projectionMatrixInverse);else{let D=Ht+Ft,Gt=G+Ft,qt=At-Vt,R=St+(mt-Vt),v=it*G/Gt*D,P=ut*G/Gt*D;q.projectionMatrix.makePerspective(qt,R,v,P,D,Gt),q.projectionMatrixInverse.copy(q.projectionMatrix).invert()}}function st(q,Y){Y===null?q.matrixWorld.copy(q.matrix):q.matrixWorld.multiplyMatrices(Y.matrixWorld,q.matrix),q.matrixWorldInverse.copy(q.matrixWorld).invert()}this.updateCamera=function(q){if(s===null)return;let Y=q.near,ct=q.far;g.texture!==null&&(g.depthNear>0&&(Y=g.depthNear),g.depthFar>0&&(ct=g.depthFar)),z.near=N.near=C.near=Y,z.far=N.far=C.far=ct,(L!==z.near||V!==z.far)&&(s.updateRenderState({depthNear:z.near,depthFar:z.far}),L=z.near,V=z.far),z.layers.mask=q.layers.mask|6,C.layers.mask=z.layers.mask&-5,N.layers.mask=z.layers.mask&-3;let mt=q.parent,et=z.cameras;st(z,mt);for(let _t=0;_t<et.length;_t++)st(et[_t],mt);et.length===2?U(z,C,N):z.projectionMatrix.copy(C.projectionMatrix),T===null&&q.isPerspectiveCamera&&(T={camera:q,fov:q.fov,zoom:q.zoom}),ot(q,z,mt)};function ot(q,Y,ct){ct===null?q.matrix.copy(Y.matrixWorld):(q.matrix.copy(ct.matrixWorld),q.matrix.invert(),q.matrix.multiply(Y.matrixWorld)),q.matrix.decompose(q.position,q.quaternion,q.scale),q.updateMatrixWorld(!0),q.projectionMatrix.copy(Y.projectionMatrix),q.projectionMatrixInverse.copy(Y.projectionMatrixInverse),q.isPerspectiveCamera&&(q.fov=vs*2*Math.atan(1/q.projectionMatrix.elements[5]),q.zoom=1)}this.getCamera=function(){return z},this.getFoveation=function(){if(!(u===null&&f===null))return l},this.setFoveation=function(q){l=q,u!==null&&(u.fixedFoveation=q),f!==null&&f.fixedFoveation!==void 0&&(f.fixedFoveation=q)},this.hasDepthSensing=function(){return g.texture!==null},this.getDepthSensingMesh=function(){return g.getMesh(z)},this.getCameraTexture=function(q){return p[q]};let lt=null;function It(q,Y){if(d=Y.getViewerPose(c||o),m=Y,d!==null){let ct=d.views;f!==null&&(t.setRenderTargetFramebuffer(x,f.framebuffer),t.setRenderTarget(x));let mt=!1;ct.length!==z.cameras.length&&(z.cameras.length=0,mt=!0);for(let G=0;G<ct.length;G++){let it=ct[G],ut=null;if(f!==null)ut=f.getViewport(it);else{let dt=h.getViewSubImage(u,it);ut=dt.viewport,G===0&&(t.setRenderTargetTextures(x,dt.colorTexture,dt.depthStencilTexture),t.setRenderTarget(x))}let ht=F[G];ht===void 0&&(ht=new Je,ht.layers.enable(G),ht.viewport=new oe,F[G]=ht),ht.matrix.fromArray(it.transform.matrix),ht.matrix.decompose(ht.position,ht.quaternion,ht.scale),ht.projectionMatrix.fromArray(it.projectionMatrix),ht.projectionMatrixInverse.copy(ht.projectionMatrix).invert(),ht.viewport.set(ut.x,ut.y,ut.width,ut.height),G===0&&(z.matrix.copy(ht.matrix),z.matrix.decompose(z.position,z.quaternion,z.scale)),mt===!0&&z.cameras.push(ht)}let et=s.enabledFeatures;if(et&&et.includes("depth-sensing")&&s.depthUsage=="gpu-optimized"&&y){h=n.getBinding();let G=h.getDepthInformation(ct[0]);G&&G.isValid&&G.texture&&g.init(G,s.renderState)}if(et&&et.includes("camera-access")&&y){t.state.unbindTexture(),h=n.getBinding();for(let G=0;G<ct.length;G++){let it=ct[G].camera;if(it){let ut=p[it];ut||(ut=new br,p[it]=ut);let ht=h.getCameraImage(it);ut.sourceTexture=ht}}}}for(let ct=0;ct<_.length;ct++){let mt=S[ct],et=_[ct];mt!==null&&et!==void 0&&et.update(mt,Y,c||o)}lt&&lt(q,Y),Y.detectedPlanes&&n.dispatchEvent({type:"planesdetected",data:Y}),m=null}let bt=new Ph;bt.setAnimationLoop(It),this.setAnimationLoop=function(q){lt=q},this.dispose=function(){}}},ox=new re,Bh=new Kt;Bh.set(-1,0,0,0,1,0,0,0,1);function ax(i,t){function e(g,p){g.matrixAutoUpdate===!0&&g.updateMatrix(),p.value.copy(g.matrix)}function n(g,p){p.color.getRGB(g.fogColor.value,qc(i)),p.isFog?(g.fogNear.value=p.near,g.fogFar.value=p.far):p.isFogExp2&&(g.fogDensity.value=p.density)}function s(g,p,M,E,x){p.isNodeMaterial?p.uniformsNeedUpdate=!1:p.isMeshBasicMaterial?r(g,p):p.isMeshLambertMaterial?(r(g,p),p.envMap&&(g.envMapIntensity.value=p.envMapIntensity)):p.isMeshToonMaterial?(r(g,p),h(g,p)):p.isMeshPhongMaterial?(r(g,p),d(g,p),p.envMap&&(g.envMapIntensity.value=p.envMapIntensity)):p.isMeshStandardMaterial?(r(g,p),u(g,p),p.isMeshPhysicalMaterial&&f(g,p,x)):p.isMeshMatcapMaterial?(r(g,p),m(g,p)):p.isMeshDepthMaterial?r(g,p):p.isMeshDistanceMaterial?(r(g,p),y(g,p)):p.isMeshNormalMaterial?r(g,p):p.isLineBasicMaterial?(o(g,p),p.isLineDashedMaterial&&a(g,p)):p.isPointsMaterial?l(g,p,M,E):p.isSpriteMaterial?c(g,p):p.isShadowMaterial?(g.color.value.copy(p.color),g.opacity.value=p.opacity):p.isShaderMaterial&&(p.uniformsNeedUpdate=!1)}function r(g,p){g.opacity.value=p.opacity,p.color&&g.diffuse.value.copy(p.color),p.emissive&&g.emissive.value.copy(p.emissive).multiplyScalar(p.emissiveIntensity),p.map&&(g.map.value=p.map,e(p.map,g.mapTransform)),p.alphaMap&&(g.alphaMap.value=p.alphaMap,e(p.alphaMap,g.alphaMapTransform)),p.bumpMap&&(g.bumpMap.value=p.bumpMap,e(p.bumpMap,g.bumpMapTransform),g.bumpScale.value=p.bumpScale,p.side===je&&(g.bumpScale.value*=-1)),p.normalMap&&(g.normalMap.value=p.normalMap,e(p.normalMap,g.normalMapTransform),g.normalScale.value.copy(p.normalScale),p.side===je&&g.normalScale.value.negate()),p.displacementMap&&(g.displacementMap.value=p.displacementMap,e(p.displacementMap,g.displacementMapTransform),g.displacementScale.value=p.displacementScale,g.displacementBias.value=p.displacementBias),p.emissiveMap&&(g.emissiveMap.value=p.emissiveMap,e(p.emissiveMap,g.emissiveMapTransform)),p.specularMap&&(g.specularMap.value=p.specularMap,e(p.specularMap,g.specularMapTransform)),p.alphaTest>0&&(g.alphaTest.value=p.alphaTest);let M=t.get(p),E=M.envMap,x=M.envMapRotation;E&&(g.envMap.value=E,g.envMapRotation.value.setFromMatrix4(ox.makeRotationFromEuler(x)).transpose(),E.isCubeTexture&&E.isRenderTargetTexture===!1&&g.envMapRotation.value.premultiply(Bh),g.reflectivity.value=p.reflectivity,g.ior.value=p.ior,g.refractionRatio.value=p.refractionRatio),p.lightMap&&(g.lightMap.value=p.lightMap,g.lightMapIntensity.value=p.lightMapIntensity,e(p.lightMap,g.lightMapTransform)),p.aoMap&&(g.aoMap.value=p.aoMap,g.aoMapIntensity.value=p.aoMapIntensity,e(p.aoMap,g.aoMapTransform))}function o(g,p){g.diffuse.value.copy(p.color),g.opacity.value=p.opacity,p.map&&(g.map.value=p.map,e(p.map,g.mapTransform))}function a(g,p){g.dashSize.value=p.dashSize,g.totalSize.value=p.dashSize+p.gapSize,g.scale.value=p.scale}function l(g,p,M,E){g.diffuse.value.copy(p.color),g.opacity.value=p.opacity,g.size.value=p.size*M,g.scale.value=E*.5,p.map&&(g.map.value=p.map,e(p.map,g.uvTransform)),p.alphaMap&&(g.alphaMap.value=p.alphaMap,e(p.alphaMap,g.alphaMapTransform)),p.alphaTest>0&&(g.alphaTest.value=p.alphaTest)}function c(g,p){g.diffuse.value.copy(p.color),g.opacity.value=p.opacity,g.rotation.value=p.rotation,p.map&&(g.map.value=p.map,e(p.map,g.mapTransform)),p.alphaMap&&(g.alphaMap.value=p.alphaMap,e(p.alphaMap,g.alphaMapTransform)),p.alphaTest>0&&(g.alphaTest.value=p.alphaTest)}function d(g,p){g.specular.value.copy(p.specular),g.shininess.value=Math.max(p.shininess,1e-4)}function h(g,p){p.gradientMap&&(g.gradientMap.value=p.gradientMap)}function u(g,p){g.metalness.value=p.metalness,p.metalnessMap&&(g.metalnessMap.value=p.metalnessMap,e(p.metalnessMap,g.metalnessMapTransform)),g.roughness.value=p.roughness,p.roughnessMap&&(g.roughnessMap.value=p.roughnessMap,e(p.roughnessMap,g.roughnessMapTransform)),p.envMap&&(g.envMapIntensity.value=p.envMapIntensity)}function f(g,p,M){g.ior.value=p.ior,p.sheen>0&&(g.sheenColor.value.copy(p.sheenColor).multiplyScalar(p.sheen),g.sheenRoughness.value=p.sheenRoughness,p.sheenColorMap&&(g.sheenColorMap.value=p.sheenColorMap,e(p.sheenColorMap,g.sheenColorMapTransform)),p.sheenRoughnessMap&&(g.sheenRoughnessMap.value=p.sheenRoughnessMap,e(p.sheenRoughnessMap,g.sheenRoughnessMapTransform))),p.clearcoat>0&&(g.clearcoat.value=p.clearcoat,g.clearcoatRoughness.value=p.clearcoatRoughness,p.clearcoatMap&&(g.clearcoatMap.value=p.clearcoatMap,e(p.clearcoatMap,g.clearcoatMapTransform)),p.clearcoatRoughnessMap&&(g.clearcoatRoughnessMap.value=p.clearcoatRoughnessMap,e(p.clearcoatRoughnessMap,g.clearcoatRoughnessMapTransform)),p.clearcoatNormalMap&&(g.clearcoatNormalMap.value=p.clearcoatNormalMap,e(p.clearcoatNormalMap,g.clearcoatNormalMapTransform),g.clearcoatNormalScale.value.copy(p.clearcoatNormalScale),p.side===je&&g.clearcoatNormalScale.value.negate())),p.dispersion>0&&(g.dispersion.value=p.dispersion),p.retroreflectivity>0&&(g.retroreflectivity.value=p.retroreflectivity),p.iridescence>0&&(g.iridescence.value=p.iridescence,g.iridescenceIOR.value=p.iridescenceIOR,g.iridescenceThicknessMinimum.value=p.iridescenceThicknessRange[0],g.iridescenceThicknessMaximum.value=p.iridescenceThicknessRange[1],p.iridescenceMap&&(g.iridescenceMap.value=p.iridescenceMap,e(p.iridescenceMap,g.iridescenceMapTransform)),p.iridescenceThicknessMap&&(g.iridescenceThicknessMap.value=p.iridescenceThicknessMap,e(p.iridescenceThicknessMap,g.iridescenceThicknessMapTransform))),p.transmission>0&&(g.transmission.value=p.transmission,g.transmissionSamplerMap.value=M.texture,g.transmissionSamplerSize.value.set(M.width,M.height),p.transmissionMap&&(g.transmissionMap.value=p.transmissionMap,e(p.transmissionMap,g.transmissionMapTransform)),g.thickness.value=p.thickness,p.thicknessMap&&(g.thicknessMap.value=p.thicknessMap,e(p.thicknessMap,g.thicknessMapTransform)),g.attenuationDistance.value=p.attenuationDistance,g.attenuationColor.value.copy(p.attenuationColor)),p.anisotropy>0&&(g.anisotropyVector.value.set(p.anisotropy*Math.cos(p.anisotropyRotation),p.anisotropy*Math.sin(p.anisotropyRotation)),p.anisotropyMap&&(g.anisotropyMap.value=p.anisotropyMap,e(p.anisotropyMap,g.anisotropyMapTransform))),g.specularIntensity.value=p.specularIntensity,g.specularColor.value.copy(p.specularColor),p.specularColorMap&&(g.specularColorMap.value=p.specularColorMap,e(p.specularColorMap,g.specularColorMapTransform)),p.specularIntensityMap&&(g.specularIntensityMap.value=p.specularIntensityMap,e(p.specularIntensityMap,g.specularIntensityMapTransform))}function m(g,p){p.matcap&&(g.matcap.value=p.matcap)}function y(g,p){let M=t.get(p).light;g.referencePosition.value.setFromMatrixPosition(M.matrixWorld),g.nearDistance.value=M.shadow.camera.near,g.farDistance.value=M.shadow.camera.far}return{refreshFogUniforms:n,refreshMaterialUniforms:s}}function lx(i,t,e,n){let s={},r={},o=[],a=i.getParameter(i.MAX_UNIFORM_BUFFER_BINDINGS);function l(x,_){let S=_.program;n.uniformBlockBinding(x,S)}function c(x,_){let S=s[x.id];S===void 0&&(g(x),S=d(x),s[x.id]=S,x.addEventListener("dispose",M));let A=_.program;n.updateUBOMapping(x,A);let b=t.render.frame;r[x.id]!==b&&(u(x),r[x.id]=b)}function d(x){let _=h();x.__bindingPointIndex=_;let S=i.createBuffer(),A=x.__size,b=x.usage;return i.bindBuffer(i.UNIFORM_BUFFER,S),i.bufferData(i.UNIFORM_BUFFER,A,b),i.bindBuffer(i.UNIFORM_BUFFER,null),i.bindBufferBase(i.UNIFORM_BUFFER,_,S),S}function h(){for(let x=0;x<a;x++)if(o.indexOf(x)===-1)return o.push(x),x;return $t("WebGLRenderer: Maximum number of simultaneously usable uniforms groups reached."),0}function u(x){let _=s[x.id],S=x.uniforms,A=x.__cache;i.bindBuffer(i.UNIFORM_BUFFER,_);for(let b=0,T=S.length;b<T;b++){let C=S[b];if(Array.isArray(C))for(let N=0,F=C.length;N<F;N++)f(C[N],b,N,A);else f(C,b,0,A)}i.bindBuffer(i.UNIFORM_BUFFER,null)}function f(x,_,S,A){if(y(x,_,S,A)===!0){let b=x.__offset,T=x.value;if(Array.isArray(T)){let C=0;for(let N=0;N<T.length;N++){let F=T[N],z=p(F);m(F,x.__data,C),typeof F!="number"&&typeof F!="boolean"&&!F.isMatrix3&&!ArrayBuffer.isView(F)&&(C+=z.storage/Float32Array.BYTES_PER_ELEMENT)}}else m(T,x.__data,0);i.bufferSubData(i.UNIFORM_BUFFER,b,x.__data)}}function m(x,_,S){typeof x=="number"||typeof x=="boolean"?_[0]=x:x.isMatrix3?(_[0]=x.elements[0],_[1]=x.elements[1],_[2]=x.elements[2],_[3]=0,_[4]=x.elements[3],_[5]=x.elements[4],_[6]=x.elements[5],_[7]=0,_[8]=x.elements[6],_[9]=x.elements[7],_[10]=x.elements[8],_[11]=0):ArrayBuffer.isView(x)?_.set(new x.constructor(x.buffer,x.byteOffset,_.length)):x.toArray(_,S)}function y(x,_,S,A){let b=x.value,T=_+"_"+S;if(A[T]===void 0)return typeof b=="number"||typeof b=="boolean"?A[T]=b:ArrayBuffer.isView(b)?A[T]=b.slice():A[T]=b.clone(),!0;{let C=A[T];if(typeof b=="number"||typeof b=="boolean"){if(C!==b)return A[T]=b,!0}else{if(ArrayBuffer.isView(b))return!0;if(C.equals(b)===!1)return C.copy(b),!0}}return!1}function g(x){let _=x.uniforms,S=0,A=16;for(let T=0,C=_.length;T<C;T++){let N=Array.isArray(_[T])?_[T]:[_[T]];for(let F=0,z=N.length;F<z;F++){let L=N[F],V=Array.isArray(L.value)?L.value:[L.value];for(let $=0,J=V.length;$<J;$++){let rt=V[$],k=p(rt),Z=S%A,U=Z%k.boundary,st=Z+U;S+=U,st!==0&&A-st<k.storage&&(S+=A-st),L.__data=new Float32Array(k.storage/Float32Array.BYTES_PER_ELEMENT),L.__offset=S,S+=k.storage}}}let b=S%A;return b>0&&(S+=A-b),x.__size=S,x.__cache={},this}function p(x){let _={boundary:0,storage:0};return typeof x=="number"||typeof x=="boolean"?(_.boundary=4,_.storage=4):x.isVector2?(_.boundary=8,_.storage=8):x.isVector3||x.isColor?(_.boundary=16,_.storage=12):x.isVector4?(_.boundary=16,_.storage=16):x.isMatrix3?(_.boundary=48,_.storage=48):x.isMatrix4?(_.boundary=64,_.storage=64):x.isTexture?Yt("WebGLRenderer: Texture samplers can not be part of an uniforms group."):ArrayBuffer.isView(x)?(_.boundary=16,_.storage=x.byteLength):Yt("WebGLRenderer: Unsupported uniform value type.",x),_}function M(x){let _=x.target;_.removeEventListener("dispose",M);let S=o.indexOf(_.__bindingPointIndex);o.splice(S,1),i.deleteBuffer(s[_.id]),delete s[_.id],delete r[_.id]}function E(){for(let x in s)i.deleteBuffer(s[x]);o=[],s={},r={}}return{bind:l,update:c,dispose:E}}var cx=new Uint16Array([12469,15057,12620,14925,13266,14620,13807,14376,14323,13990,14545,13625,14713,13328,14840,12882,14931,12528,14996,12233,15039,11829,15066,11525,15080,11295,15085,10976,15082,10705,15073,10495,13880,14564,13898,14542,13977,14430,14158,14124,14393,13732,14556,13410,14702,12996,14814,12596,14891,12291,14937,11834,14957,11489,14958,11194,14943,10803,14921,10506,14893,10278,14858,9960,14484,14039,14487,14025,14499,13941,14524,13740,14574,13468,14654,13106,14743,12678,14818,12344,14867,11893,14889,11509,14893,11180,14881,10751,14852,10428,14812,10128,14765,9754,14712,9466,14764,13480,14764,13475,14766,13440,14766,13347,14769,13070,14786,12713,14816,12387,14844,11957,14860,11549,14868,11215,14855,10751,14825,10403,14782,10044,14729,9651,14666,9352,14599,9029,14967,12835,14966,12831,14963,12804,14954,12723,14936,12564,14917,12347,14900,11958,14886,11569,14878,11247,14859,10765,14828,10401,14784,10011,14727,9600,14660,9289,14586,8893,14508,8533,15111,12234,15110,12234,15104,12216,15092,12156,15067,12010,15028,11776,14981,11500,14942,11205,14902,10752,14861,10393,14812,9991,14752,9570,14682,9252,14603,8808,14519,8445,14431,8145,15209,11449,15208,11451,15202,11451,15190,11438,15163,11384,15117,11274,15055,10979,14994,10648,14932,10343,14871,9936,14803,9532,14729,9218,14645,8742,14556,8381,14461,8020,14365,7603,15273,10603,15272,10607,15267,10619,15256,10631,15231,10614,15182,10535,15118,10389,15042,10167,14963,9787,14883,9447,14800,9115,14710,8665,14615,8318,14514,7911,14411,7507,14279,7198,15314,9675,15313,9683,15309,9712,15298,9759,15277,9797,15229,9773,15166,9668,15084,9487,14995,9274,14898,8910,14800,8539,14697,8234,14590,7790,14479,7409,14367,7067,14178,6621,15337,8619,15337,8631,15333,8677,15325,8769,15305,8871,15264,8940,15202,8909,15119,8775,15022,8565,14916,8328,14804,8009,14688,7614,14569,7287,14448,6888,14321,6483,14088,6171,15350,7402,15350,7419,15347,7480,15340,7613,15322,7804,15287,7973,15229,8057,15148,8012,15046,7846,14933,7611,14810,7357,14682,7069,14552,6656,14421,6316,14251,5948,14007,5528,15356,5942,15356,5977,15353,6119,15348,6294,15332,6551,15302,6824,15249,7044,15171,7122,15070,7050,14949,6861,14818,6611,14679,6349,14538,6067,14398,5651,14189,5311,13935,4958,15359,4123,15359,4153,15356,4296,15353,4646,15338,5160,15311,5508,15263,5829,15188,6042,15088,6094,14966,6001,14826,5796,14678,5543,14527,5287,14377,4985,14133,4586,13869,4257,15360,1563,15360,1642,15358,2076,15354,2636,15341,3350,15317,4019,15273,4429,15203,4732,15105,4911,14981,4932,14836,4818,14679,4621,14517,4386,14359,4156,14083,3795,13808,3437,15360,122,15360,137,15358,285,15355,636,15344,1274,15322,2177,15281,2765,15215,3223,15120,3451,14995,3569,14846,3567,14681,3466,14511,3305,14344,3121,14037,2800,13753,2467,15360,0,15360,1,15359,21,15355,89,15346,253,15325,479,15287,796,15225,1148,15133,1492,15008,1749,14856,1882,14685,1886,14506,1783,14324,1608,13996,1398,13702,1183]),Wn=null;function ux(){return Wn===null&&(Wn=new ra(cx,16,16,wi,Be),Wn.name="DFG_LUT",Wn.minFilter=Ne,Wn.magFilter=Ne,Wn.wrapS=In,Wn.wrapT=In,Wn.generateMipmaps=!1,Wn.needsUpdate=!0),Wn}var yl=class{constructor(t={}){let{canvas:e=ju(),context:n=null,depth:s=!0,stencil:r=!1,alpha:o=!1,antialias:a=!1,premultipliedAlpha:l=!0,preserveDrawingBuffer:c=!1,powerPreference:d="default",failIfMajorPerformanceCaveat:h=!1,reversedDepthBuffer:u=!1,outputBufferType:f=en}=t;this.isWebGLRenderer=!0;let m;if(n!==null){if(typeof WebGLRenderingContext<"u"&&n instanceof WebGLRenderingContext)throw new Error("THREE.WebGLRenderer: WebGL 1 is not supported since r163.");m=n.getContextAttributes().alpha}else m=o;let y=f,g=new Set([Na,Ua,Da]),p=new Set([en,Sn,Os,zs,Pa,La]),M=new Uint32Array(4),E=new Int32Array(4),x=new I,_=null,S=null,A=[],b=[],T=null;this.domElement=e,this.debug={checkShaderErrors:!0,diagnostics:{keywords:!1},onShaderError:null},this.autoClear=!0,this.autoClearColor=!0,this.autoClearDepth=!0,this.autoClearStencil=!0,this.sortObjects=!0,this.clippingPlanes=[],this.localClippingEnabled=!1,this.toneMapping=Mn,this.toneMappingExposure=1,this.transmissionResolutionScale=1;let C=this,N=!1,F=null,z=null,L=null,V=null;this._outputColorSpace=we;let $=0,J=0,rt=null,k=-1,Z=null,U=new oe,st=new oe,ot=null,lt=new Xt(0),It=0,bt=e.width,q=e.height,Y=1,ct=null,mt=null,et=new oe(0,0,bt,q),_t=new oe(0,0,bt,q),Ht=!1,G=new Es,it=!1,ut=!1,ht=new re,dt=new I,At=new oe,St={background:null,fog:null,environment:null,overrideMaterial:null,isScene:!0},Ft=!1;function Vt(){return rt===null?Y:1}let D=n;function Gt(w,B){return e.getContext(w,B)}let qt,R,v,P,H,K,ft,gt,Q,tt,yt,Ut,vt,xt,Pt,Nt,Zt,O,Mt,nt,Et,Ct,pt;try{let w={alpha:!0,depth:s,stencil:r,antialias:a,premultipliedAlpha:l,preserveDrawingBuffer:c,powerPreference:d,failIfMajorPerformanceCaveat:h};if("setAttribute"in e&&e.setAttribute("data-engine",`three.js r${"186"}`),e.addEventListener("webglcontextlost",ye,!1),e.addEventListener("webglcontextrestored",ce,!1),e.addEventListener("webglcontextcreationerror",mn,!1),D===null){let B="webgl2";if(D=Gt(B,w),D===null)throw Gt(B)?new Error("THREE.WebGLRenderer: Error creating WebGL context with your selected attributes."):new Error("THREE.WebGLRenderer: Error creating WebGL context.")}Wt()}catch(w){throw e.removeEventListener("webglcontextlost",ye,!1),e.removeEventListener("webglcontextrestored",ce,!1),e.removeEventListener("webglcontextcreationerror",mn,!1),$t("WebGLRenderer: "+w.message),w}function Wt(){qt=new xg(D),qt.init(),Et=new ix(D,qt),R=new ag(D,qt,t,Et),v=new ex(D,qt),R.reversedDepthBuffer&&u&&v.buffers.depth.setReversed(!0),z=D.createFramebuffer(),L=D.createFramebuffer(),V=D.createFramebuffer(),P=new vg(D),H=new H2,K=new nx(D,qt,v,H,R,Et,P),ft=new gg(C),gt=new Mp(D),Ct=new rg(D,gt),Q=new yg(D,gt,P,Ct),tt=new Mg(D,Q,gt,Ct,P),O=new bg(D,R,K),Pt=new lg(H),yt=new k2(C,ft,qt,R,Ct,Pt),Ut=new ax(C,H),vt=new G2,xt=new Z2(qt),Zt=new sg(C,ft,v,tt,m,l),Nt=new tx(C,tt,R),pt=new lx(D,P,R,v),Mt=new og(D,qt,P),nt=new _g(D,qt,P),P.programs=yt.programs,C.capabilities=R,C.extensions=qt,C.properties=H,C.renderLists=vt,C.shadowMap=Nt,C.state=v,C.info=P}y!==en&&(T=new wg(y,e.width,e.height,a,s,r));let zt=new u0(C,D);this.xr=zt,this.getContext=function(){return D},this.getContextAttributes=function(){return D.getContextAttributes()},this.forceContextLoss=function(){let w=qt.get("WEBGL_lose_context");w&&w.loseContext()},this.forceContextRestore=function(){let w=qt.get("WEBGL_lose_context");w&&w.restoreContext()},this.getPixelRatio=function(){return Y},this.setPixelRatio=function(w){w!==void 0&&(Y=w,this.setSize(bt,q,!1))},this.getSize=function(w){return w.set(bt,q)},this.setSize=function(w,B,j=!0){if(zt.isPresenting){Yt("WebGLRenderer: Can't change size while VR device is presenting.");return}bt=w,q=B,e.width=Math.floor(w*Y),e.height=Math.floor(B*Y),j===!0&&(e.style.width=w+"px",e.style.height=B+"px"),T!==null&&T.setSize(e.width,e.height),this.setViewport(0,0,w,B)},this.getDrawingBufferSize=function(w){return w.set(bt*Y,q*Y).floor()},this.setDrawingBufferSize=function(w,B,j){bt=w,q=B,Y=j,e.width=Math.floor(w*j),e.height=Math.floor(B*j),this.setViewport(0,0,w,B)},this.setEffects=function(w){if(y===en){$t("WebGLRenderer: setEffects() requires outputBufferType set to HalfFloatType or FloatType.");return}if(w){for(let B=0;B<w.length;B++)if(w[B].isOutputPass===!0){Yt("WebGLRenderer: OutputPass is not needed in setEffects(). Tone mapping and color space conversion are applied automatically.");break}}T.setEffects(w||[])},this.getCurrentViewport=function(w){return w.copy(U)},this.getViewport=function(w){return w.copy(et)},this.setViewport=function(w,B,j,W){w.isVector4?et.set(w.x,w.y,w.z,w.w):et.set(w,B,j,W),v.viewport(U.copy(et).multiplyScalar(Y).round())},this.getScissor=function(w){return w.copy(_t)},this.setScissor=function(w,B,j,W){w.isVector4?_t.set(w.x,w.y,w.z,w.w):_t.set(w,B,j,W),v.scissor(st.copy(_t).multiplyScalar(Y).round())},this.getScissorTest=function(){return Ht},this.setScissorTest=function(w){v.setScissorTest(Ht=w)},this.setOpaqueSort=function(w){ct=w},this.setTransparentSort=function(w){mt=w},this.getClearColor=function(w){return w.copy(Zt.getClearColor())},this.setClearColor=function(){Zt.setClearColor(...arguments)},this.getClearAlpha=function(){return Zt.getClearAlpha()},this.setClearAlpha=function(){Zt.setClearAlpha(...arguments)},this.clear=function(w=!0,B=!0,j=!0){let W=0;if(w){let X=!1;if(rt!==null){let Rt=rt.texture.format;X=g.has(Rt)}if(X){let Rt=rt.texture.type,Dt=p.has(Rt),Tt=Zt.getClearColor(),Bt=Zt.getClearAlpha(),kt=Tt.r,te=Tt.g,ne=Tt.b;Dt?(M[0]=kt,M[1]=te,M[2]=ne,M[3]=Bt,D.clearBufferuiv(D.COLOR,0,M)):(E[0]=kt,E[1]=te,E[2]=ne,E[3]=Bt,D.clearBufferiv(D.COLOR,0,E))}else W|=D.COLOR_BUFFER_BIT}B&&(W|=D.DEPTH_BUFFER_BIT,this.state.buffers.depth.setMask(!0)),j&&(W|=D.STENCIL_BUFFER_BIT,this.state.buffers.stencil.setMask(4294967295)),W!==0&&D.clear(W)},this.clearColor=function(){this.clear(!0,!1,!1)},this.clearDepth=function(){this.clear(!1,!0,!1)},this.clearStencil=function(){this.clear(!1,!1,!0)},this.setNodesHandler=function(w){w.setRenderer(this),F=w},this.dispose=function(){e.removeEventListener("webglcontextlost",ye,!1),e.removeEventListener("webglcontextrestored",ce,!1),e.removeEventListener("webglcontextcreationerror",mn,!1),Zt.dispose(),vt.dispose(),xt.dispose(),H.dispose(),ft.dispose(),tt.dispose(),Ct.dispose(),pt.dispose(),yt.dispose(),zt.dispose(),zt.removeEventListener("sessionstart",D0),zt.removeEventListener("sessionend",U0),Ci.stop()};function ye(w){w.preventDefault(),pr("WebGLRenderer: Context Lost."),N=!0}function ce(){pr("WebGLRenderer: Context Restored."),N=!1;let w=P.autoReset,B=Nt.enabled,j=Nt.autoUpdate,W=Nt.needsUpdate,X=Nt.type;Wt(),P.autoReset=w,Nt.enabled=B,Nt.autoUpdate=j,Nt.needsUpdate=W,Nt.type=X}function mn(w){$t("WebGLRenderer: A WebGL context could not be created. Reason: ",w.statusMessage)}function An(w){let B=w.target;B.removeEventListener("dispose",An),Od(B)}function Od(w){zd(w),H.remove(w)}function zd(w){let B=H.get(w).programs;B!==void 0&&(B.forEach(function(j){yt.releaseProgram(j)}),w.isShaderMaterial&&yt.releaseShaderCache(w))}this.renderBufferDirect=function(w,B,j,W,X,Rt){B===null&&(B=St);let Dt=X.isMesh&&X.matrixWorld.determinantAffine()<0,Tt=Vd(w,B,j,W,X);v.setMaterial(W,Dt);let Bt=j.index,kt=1;if(W.wireframe===!0){if(Bt=Q.getWireframeAttribute(j),Bt===void 0)return;kt=2}let te=j.drawRange,ne=j.attributes.position,Ot=te.start*kt,ue=(te.start+te.count)*kt;Rt!==null&&(Ot=Math.max(Ot,Rt.start*kt),ue=Math.min(ue,(Rt.start+Rt.count)*kt)),Bt!==null?(Ot=Math.max(Ot,0),ue=Math.min(ue,Bt.count)):ne!=null&&(Ot=Math.max(Ot,0),ue=Math.min(ue,ne.count));let Ae=ue-Ot;if(Ae<0||Ae===1/0)return;Ct.setup(X,W,Tt,j,Bt);let be,ge=Mt;if(Bt!==null&&(be=gt.get(Bt),ge=nt,ge.setIndex(be)),X.isMesh)W.wireframe===!0?(v.setLineWidth(W.wireframeLinewidth*Vt()),ge.setMode(D.LINES)):ge.setMode(D.TRIANGLES);else if(X.isLine){let He=W.linewidth;He===void 0&&(He=1),v.setLineWidth(He*Vt()),X.isLineSegments?ge.setMode(D.LINES):X.isLineLoop?ge.setMode(D.LINE_LOOP):ge.setMode(D.LINE_STRIP)}else X.isPoints?ge.setMode(D.POINTS):X.isSprite&&ge.setMode(D.TRIANGLES);if(X.isBatchedMesh)if(qt.get("WEBGL_multi_draw"))ge.renderMultiDraw(X._multiDrawStarts,X._multiDrawCounts,X._multiDrawCount);else{let He=X._multiDrawStarts,Lt=X._multiDrawCounts,$e=X._multiDrawCount,ae=Bt?gt.get(Bt).bytesPerElement:1,cn=H.get(W).currentProgram.getUniforms();for(let Rn=0;Rn<$e;Rn++)cn.setValue(D,"_gl_DrawID",Rn),ge.render(He[Rn]/ae,Lt[Rn])}else if(X.isInstancedMesh)ge.renderInstances(Ot,Ae,X.count);else if(j.isInstancedBufferGeometry){let He=j._maxInstanceCount!==void 0?j._maxInstanceCount:1/0,Lt=Math.min(j.instanceCount,He);ge.renderInstances(Ot,Ae,Lt)}else ge.render(Ot,Ae)};function L0(w,B,j,W){F!==null&&w.isNodeMaterial&&F.setObject(W,w),it===!0&&Pt.setState(w,j,!1),w.transparent===!0&&w.side===qe&&w.forceSinglePass===!1?(w.side=je,w.needsUpdate=!0,fo(w,B,W),w.side=bi,w.needsUpdate=!0,fo(w,B,W),w.side=qe):fo(w,B,W)}this.compile=function(w,B,j=null){j===null&&(j=w),F!==null&&F.renderStart(w,B,j),S=xt.get(j),S.init(B),b.push(S),j.traverseVisible(function(X){X.isLight&&X.layers.test(B.layers)&&(S.pushLight(X),X.castShadow&&S.pushShadow(X))}),w!==j&&w.traverseVisible(function(X){X.isLight&&X.layers.test(B.layers)&&(S.pushLight(X),X.castShadow&&S.pushShadow(X))}),S.setupLights(),F!==null&&F.updateLights(S.state.lightsArray),ut=this.localClippingEnabled,it=Pt.init(this.clippingPlanes,ut),it===!0&&Pt.setGlobalState(this.clippingPlanes,B),F!==null&&Nt.render(S.state.shadowsArray,j,B);let W=new Set;return w.traverse(function(X){if(!(X.isMesh||X.isPoints||X.isLine||X.isSprite))return;let Rt=X.material;if(Rt)if(Array.isArray(Rt))for(let Dt=0;Dt<Rt.length;Dt++){let Tt=Rt[Dt];L0(Tt,j,B,X),W.add(Tt)}else L0(Rt,j,B,X),W.add(Rt)}),S=b.pop(),F!==null&&F.renderEnd(),W},this.compileAsync=function(w,B,j=null){let W=this.compile(w,B,j);return new Promise(X=>{function Rt(){if(W.forEach(function(Dt){let Bt=H.get(Dt).currentProgram;(Bt===void 0||Bt.isReady())&&W.delete(Dt)}),W.size===0){X(w);return}setTimeout(Rt,10)}qt.get("KHR_parallel_shader_compile")!==null?Rt():setTimeout(Rt,10)})};let Bl=null;function kd(w){Bl&&Bl(w)}function D0(){Ci.stop()}function U0(){Ci.start()}let Ci=new Ph;Ci.setAnimationLoop(kd),typeof self<"u"&&Ci.setContext(self),this.setAnimationLoop=function(w){Bl=w,zt.setAnimationLoop(w),w===null?Ci.stop():Ci.start()},zt.addEventListener("sessionstart",D0),zt.addEventListener("sessionend",U0),this.render=function(w,B){if(B!==void 0&&B.isCamera!==!0){$t("WebGLRenderer.render: camera is not an instance of THREE.Camera.");return}if(N===!0)return;F!==null&&F.renderStart(w,B);let j=zt.enabled===!0&&zt.isPresenting===!0,W=T!==null&&(rt===null||j)&&T.begin(C,rt);if(w.matrixWorldAutoUpdate===!0&&w.updateMatrixWorld(),B.parent===null&&B.matrixWorldAutoUpdate===!0&&B.updateMatrixWorld(),zt.enabled===!0&&zt.isPresenting===!0&&(T===null||T.isCompositing()===!1)&&(zt.cameraAutoUpdate===!0&&zt.updateCamera(B),B=zt.getCamera()),w.isScene===!0&&w.onBeforeRender(C,w,B,rt),S=xt.get(w,b.length),S.init(B),S.state.textureUnits=K.getTextureUnits(),b.push(S),ht.multiplyMatrices(B.projectionMatrix,B.matrixWorldInverse),G.setFromProjectionMatrix(ht,vn,B.reversedDepth),ut=this.localClippingEnabled,it=Pt.init(this.clippingPlanes,ut),_=vt.get(w,A.length),_.init(),A.push(_),zt.enabled===!0&&zt.isPresenting===!0){let Dt=C.xr.getDepthSensingMesh();Dt!==null&&Ol(Dt,B,-1/0,C.sortObjects)}Ol(w,B,0,C.sortObjects),_.finish(),F!==null&&F.updateLights(S.state.lightsArray),C.sortObjects===!0&&_.sort(ct,mt),Ft=zt.enabled===!1||zt.isPresenting===!1||zt.hasDepthSensing()===!1,Ft&&Zt.addToRenderList(_,w),this.info.render.frame++,this.info.autoReset===!0&&this.info.reset(),it===!0&&Pt.beginShadows();let X=S.state.shadowsArray;if(Nt.render(X,w,B),it===!0&&Pt.endShadows(),(W&&T.hasRenderPass())===!1){let Dt=_.opaque,Tt=_.transmissive;if(S.setupLights(),B.isArrayCamera){let Bt=B.cameras;if(Tt.length>0)for(let kt=0,te=Bt.length;kt<te;kt++){let ne=Bt[kt];F0(Dt,Tt,w,ne)}Ft&&Zt.render(w);for(let kt=0,te=Bt.length;kt<te;kt++){let ne=Bt[kt];N0(_,w,ne,ne.viewport)}}else Tt.length>0&&F0(Dt,Tt,w,B),Ft&&Zt.render(w),N0(_,w,B)}rt!==null&&J===0&&(K.updateMultisampleRenderTarget(rt),K.updateRenderTargetMipmap(rt)),W&&T.end(C),w.isScene===!0&&w.onAfterRender(C,w,B),Ct.resetDefaultState(),k=-1,Z=null,b.pop(),b.length>0?(S=b[b.length-1],K.setTextureUnits(S.state.textureUnits),it===!0&&Pt.setGlobalState(C.clippingPlanes,S.state.camera)):S=null,A.pop(),A.length>0?_=A[A.length-1]:_=null,F!==null&&F.renderEnd()};function Ol(w,B,j,W){if(w.visible===!1)return;if(w.layers.test(B.layers)){if(w.isGroup)j=w.renderOrder;else if(w.isLOD)w.autoUpdate===!0&&w.update(B);else if(w.isLightProbeGrid)S.pushLightProbeGrid(w);else if(w.isLight)S.pushLight(w),w.castShadow&&S.pushShadow(w);else if(w.isSprite){if(!w.frustumCulled||w.intersectsFrustum(G)){W&&At.setFromMatrixPosition(w.matrixWorld).applyMatrix4(ht);let Dt=tt.update(w),Tt=w.material;Tt.visible&&_.push(w,Dt,Tt,j,At.z,null,B)}}else if((w.isMesh||w.isLine||w.isPoints)&&(!w.frustumCulled||w.intersectsFrustum(G))){let Dt=tt.update(w),Tt=w.material;if(W&&(w.boundingSphere!==void 0?(w.boundingSphere===null&&w.computeBoundingSphere(),At.copy(w.boundingSphere.center)):(Dt.boundingSphere===null&&Dt.computeBoundingSphere(),At.copy(Dt.boundingSphere.center)),At.applyMatrix4(w.matrixWorld).applyMatrix4(ht)),Array.isArray(Tt)){let Bt=Dt.groups;for(let kt=0,te=Bt.length;kt<te;kt++){let ne=Bt[kt],Ot=Tt[ne.materialIndex];Ot&&Ot.visible&&_.push(w,Dt,Ot,j,At.z,ne,B)}}else Tt.visible&&_.push(w,Dt,Tt,j,At.z,null,B)}}let Rt=w.children;for(let Dt=0,Tt=Rt.length;Dt<Tt;Dt++)Ol(Rt[Dt],B,j,W)}function N0(w,B,j,W){let{opaque:X,transmissive:Rt,transparent:Dt}=w;S.setupLightsView(j),it===!0&&Pt.setGlobalState(C.clippingPlanes,j),W&&v.viewport(U.copy(W)),X.length>0&&ho(X,B,j),Rt.length>0&&ho(Rt,B,j),Dt.length>0&&ho(Dt,B,j),v.buffers.depth.setTest(!0),v.buffers.depth.setMask(!0),v.buffers.color.setMask(!0),v.setPolygonOffset(!1)}function F0(w,B,j,W){if((j.isScene===!0?j.overrideMaterial:null)!==null)return;if(S.state.transmissionRenderTarget[W.id]===void 0){let Ot=qt.has("EXT_color_buffer_half_float")||qt.has("EXT_color_buffer_float");S.state.transmissionRenderTarget[W.id]=new Te(1,1,{generateMipmaps:!0,type:Ot?Be:en,minFilter:Gn,samples:Math.max(4,R.samples),stencilBuffer:r,resolveDepthBuffer:!1,resolveStencilBuffer:!1,storeMultisampledDepthBuffer:!1,storeMultisampledStencilBuffer:!1,colorSpace:ie.workingColorSpace})}let Rt=S.state.transmissionRenderTarget[W.id],Dt=W.viewport||U;Rt.setSize(Dt.z*C.transmissionResolutionScale,Dt.w*C.transmissionResolutionScale);let Tt=C.getRenderTarget(),Bt=C.getActiveCubeFace(),kt=C.getActiveMipmapLevel();C.setRenderTarget(Rt),C.getClearColor(lt),It=C.getClearAlpha(),It<1&&C.setClearColor(16777215,.5),C.clear(),Ft&&Zt.render(j);let te=C.toneMapping;C.toneMapping=Mn;let ne=W.viewport;if(W.viewport!==void 0&&(W.viewport=void 0),S.setupLightsView(W),it===!0&&Pt.setGlobalState(C.clippingPlanes,W),ho(w,j,W),K.updateMultisampleRenderTarget(Rt),K.updateRenderTargetMipmap(Rt),qt.has("WEBGL_multisampled_render_to_texture")===!1){let Ot=!1;for(let ue=0,Ae=B.length;ue<Ae;ue++){let be=B[ue],{object:ge,geometry:He,material:Lt,group:$e}=be;if(Lt.side===qe&&ge.layers.test(W.layers)){let ae=Lt.side;Lt.side=je,Lt.needsUpdate=!0,B0(ge,j,W,He,Lt,$e),Lt.side=ae,Lt.needsUpdate=!0,Ot=!0}}Ot===!0&&(K.updateMultisampleRenderTarget(Rt),K.updateRenderTargetMipmap(Rt))}C.setRenderTarget(Tt,Bt,kt),C.setClearColor(lt,It),ne!==void 0&&(W.viewport=ne),C.toneMapping=te}function ho(w,B,j){let W=B.isScene===!0?B.overrideMaterial:null;for(let X=0,Rt=w.length;X<Rt;X++){let Dt=w[X],{object:Tt,geometry:Bt,group:kt}=Dt,te=Dt.material;te.allowOverride===!0&&W!==null&&(te=W),Tt.layers.test(j.layers)&&B0(Tt,B,j,Bt,te,kt)}}function B0(w,B,j,W,X,Rt){F!==null&&X.isNodeMaterial&&F.setObject(w,X),w.onBeforeRender(C,B,j,W,X,Rt),w.modelViewMatrix.multiplyMatrices(j.matrixWorldInverse,w.matrixWorld),w.normalMatrix.getNormalMatrix(w.modelViewMatrix),X.onBeforeRender(C,B,j,W,w,Rt),X.transparent===!0&&X.side===qe&&X.forceSinglePass===!1?(X.side=je,X.needsUpdate=!0,C.renderBufferDirect(j,B,W,X,w,Rt),X.side=bi,X.needsUpdate=!0,C.renderBufferDirect(j,B,W,X,w,Rt),X.side=qe):C.renderBufferDirect(j,B,W,X,w,Rt),w.onAfterRender(C,B,j,W,X,Rt)}function fo(w,B,j){B.isScene!==!0&&(B=St);let W=H.get(w),X=S.state.lights,Rt=S.state.shadowsArray,Dt=X.state.version,Tt=yt.getParameters(w,X.state,Rt,B,j,S.state.lightProbeGridArray),Bt=yt.getProgramCacheKey(Tt),kt=W.programs;W.environment=w.isMeshStandardMaterial||w.isMeshLambertMaterial||w.isMeshPhongMaterial?B.environment:null,W.fog=B.fog;let te=w.isMeshStandardMaterial||w.isMeshLambertMaterial&&!w.envMap||w.isMeshPhongMaterial&&!w.envMap;W.envMap=ft.get(w.envMap||W.environment,te),W.envMapRotation=W.environment!==null&&w.envMap===null?B.environmentRotation:w.envMapRotation,kt===void 0&&(w.addEventListener("dispose",An),kt=new Map,W.programs=kt);let ne=kt.get(Bt);if(ne!==void 0){if(W.currentProgram===ne&&W.lightsStateVersion===Dt)return z0(w,Tt),ne}else Tt.uniforms=yt.getUniforms(w),F!==null&&w.isNodeMaterial&&F.build(w,j,Tt),w.onBeforeCompile(Tt,C),ne=yt.acquireProgram(Tt,Bt),kt.set(Bt,ne),W.uniforms=Tt.uniforms;let Ot=W.uniforms;return(!w.isShaderMaterial&&!w.isRawShaderMaterial||w.clipping===!0)&&(Ot.clippingPlanes=Pt.uniform),z0(w,Tt),W.needsLights=Wd(w),W.lightsStateVersion=Dt,W.needsLights&&(Ot.ambientLightColor.value=X.state.ambient,Ot.lightProbe.value=X.state.probe,Ot.sunLights.value=X.state.sun,Ot.sunLightShadows.value=X.state.sunShadow,Ot.directionalLights.value=X.state.directional,Ot.directionalLightShadows.value=X.state.directionalShadow,Ot.spotLights.value=X.state.spot,Ot.spotLightShadows.value=X.state.spotShadow,Ot.rectAreaLights.value=X.state.rectArea,Ot.ltc_1.value=X.state.rectAreaLTC1,Ot.ltc_2.value=X.state.rectAreaLTC2,Ot.pointLights.value=X.state.point,Ot.pointLightShadows.value=X.state.pointShadow,Ot.hemisphereLights.value=X.state.hemi,Ot.sunShadowMatrix.value=X.state.sunShadowMatrix,Ot.sunShadowCascade.value=X.state.sunShadowCascade,Ot.directionalShadowMatrix.value=X.state.directionalShadowMatrix,Ot.spotLightMatrix.value=X.state.spotLightMatrix,Ot.spotLightMap.value=X.state.spotLightMap,Ot.pointShadowMatrix.value=X.state.pointShadowMatrix),W.lightProbeGrid=S.state.lightProbeGridArray.length>0,W.currentProgram=ne,W.uniformsList=null,ne}function O0(w){if(w.uniformsList===null){let B=w.currentProgram.getUniforms();w.uniformsList=Vs.seqWithValue(B.seq,w.uniforms)}return w.uniformsList}function z0(w,B){let j=H.get(w);j.outputColorSpace=B.outputColorSpace,j.batching=B.batching,j.batchingColor=B.batchingColor,j.instancing=B.instancing,j.instancingColor=B.instancingColor,j.instancingMorph=B.instancingMorph,j.skinning=B.skinning,j.morphTargets=B.morphTargets,j.morphNormals=B.morphNormals,j.morphColors=B.morphColors,j.morphTargetsCount=B.morphTargetsCount,j.numClippingPlanes=B.numClippingPlanes,j.numIntersection=B.numClipIntersection,j.vertexAlphas=B.vertexAlphas,j.vertexTangents=B.vertexTangents,j.toneMapping=B.toneMapping}function Hd(w,B){if(w.length===0)return null;if(w.length===1)return w[0].texture!==null?w[0]:null;x.setFromMatrixPosition(B.matrixWorld);for(let j=0,W=w.length;j<W;j++){let X=w[j];if(X.texture!==null&&X.boundingBox.containsPoint(x))return X}return null}function Vd(w,B,j,W,X){B.isScene!==!0&&(B=St),K.resetTextureUnits();let Rt=B.fog,Dt=W.isMeshStandardMaterial||W.isMeshLambertMaterial||W.isMeshPhongMaterial?B.environment:null,Tt=rt===null?C.outputColorSpace:rt.isXRRenderTarget===!0?rt.texture.colorSpace:ie.workingColorSpace,Bt=W.isMeshStandardMaterial||W.isMeshLambertMaterial&&!W.envMap||W.isMeshPhongMaterial&&!W.envMap,kt=ft.get(W.envMap||Dt,Bt),te=W.vertexColors===!0&&!!j.attributes.color&&j.attributes.color.itemSize===4,ne=!!j.attributes.tangent&&(!!W.normalMap||W.anisotropy>0),Ot=!!j.morphAttributes.position,ue=!!j.morphAttributes.normal,Ae=!!j.morphAttributes.color,be=Mn;W.toneMapped&&(rt===null||rt.isXRRenderTarget===!0)&&(be=C.toneMapping);let ge=j.morphAttributes.position||j.morphAttributes.normal||j.morphAttributes.color,He=ge!==void 0?ge.length:0,Lt=H.get(W),$e=S.state.lights;if(it===!0&&(ut===!0||w!==Z)){let _e=w===Z&&W.id===k;Pt.setState(W,w,_e)}let ae=!1;W.version===Lt.__version?(Lt.needsLights&&Lt.lightsStateVersion!==$e.state.version||Lt.outputColorSpace!==Tt||X.isBatchedMesh&&Lt.batching===!1||!X.isBatchedMesh&&Lt.batching===!0||X.isBatchedMesh&&Lt.batchingColor===!0&&X._colorsTexture===null||X.isBatchedMesh&&Lt.batchingColor===!1&&X._colorsTexture!==null||X.isInstancedMesh&&Lt.instancing===!1||!X.isInstancedMesh&&Lt.instancing===!0||X.isSkinnedMesh&&Lt.skinning===!1||!X.isSkinnedMesh&&Lt.skinning===!0||X.isInstancedMesh&&Lt.instancingColor===!0&&X.instanceColor===null||X.isInstancedMesh&&Lt.instancingColor===!1&&X.instanceColor!==null||X.isInstancedMesh&&Lt.instancingMorph===!0&&X.morphTexture===null||X.isInstancedMesh&&Lt.instancingMorph===!1&&X.morphTexture!==null||Lt.envMap!==kt||W.fog===!0&&Lt.fog!==Rt||Lt.numClippingPlanes!==void 0&&(Lt.numClippingPlanes!==Pt.numPlanes||Lt.numIntersection!==Pt.numIntersection)||Lt.vertexAlphas!==te||Lt.vertexTangents!==ne||Lt.morphTargets!==Ot||Lt.morphNormals!==ue||Lt.morphColors!==Ae||Lt.toneMapping!==be||Lt.morphTargetsCount!==He||!!Lt.lightProbeGrid!=S.state.lightProbeGridArray.length>0)&&(ae=!0):(ae=!0,Lt.__version=W.version);let cn=Lt.currentProgram;ae===!0&&(cn=fo(W,B,X),F&&W.isNodeMaterial&&F.onUpdateProgram(W,cn,Lt));let Rn=!1,oi=!1,qi=!1,me=cn.getUniforms(),Ee=Lt.uniforms;if(v.useProgram(cn.program)&&(Rn=!0,oi=!0,qi=!0),W.id!==k&&(k=W.id,oi=!0),Lt.needsLights){let _e=Hd(S.state.lightProbeGridArray,X);Lt.lightProbeGrid!==_e&&(Lt.lightProbeGrid=_e,oi=!0)}if(Rn||Z!==w){v.buffers.depth.getReversed()&&w.reversedDepth!==!0&&(w._reversedDepth=!0,w.updateProjectionMatrix()),me.setValue(D,"projectionMatrix",w.projectionMatrix),me.setValue(D,"viewMatrix",w.matrixWorldInverse);let li=me.map.cameraPosition;li!==void 0&&li.setValue(D,dt.setFromMatrixPosition(w.matrixWorld)),R.logarithmicDepthBuffer&&me.setValue(D,"logDepthBufFC",2/(Math.log(w.far+1)/Math.LN2)),(W.isMeshPhongMaterial||W.isMeshToonMaterial||W.isMeshLambertMaterial||W.isMeshBasicMaterial||W.isMeshStandardMaterial||W.isShaderMaterial)&&me.setValue(D,"isOrthographic",w.isOrthographicCamera===!0),Z!==w&&(Z=w,oi=!0,qi=!0)}if(Lt.needsLights&&($e.state.sunShadowMap.length>0&&me.setValue(D,"sunShadowMap",$e.state.sunShadowMap,K),$e.state.directionalShadowMap.length>0&&me.setValue(D,"directionalShadowMap",$e.state.directionalShadowMap,K),$e.state.spotShadowMap.length>0&&me.setValue(D,"spotShadowMap",$e.state.spotShadowMap,K),$e.state.pointShadowMap.length>0&&me.setValue(D,"pointShadowMap",$e.state.pointShadowMap,K)),X.isSkinnedMesh){me.setOptional(D,X,"bindMatrix"),me.setOptional(D,X,"bindMatrixInverse");let _e=X.skeleton;_e&&(_e.boneTexture===null&&_e.computeBoneTexture(),me.setValue(D,"boneTexture",_e.boneTexture,K))}X.isBatchedMesh&&(me.setOptional(D,X,"batchingTexture"),me.setValue(D,"batchingTexture",X._matricesTexture,K),me.setOptional(D,X,"batchingIdTexture"),me.setValue(D,"batchingIdTexture",X._indirectTexture,K),me.setOptional(D,X,"batchingColorTexture"),X._colorsTexture!==null&&me.setValue(D,"batchingColorTexture",X._colorsTexture,K));let ai=j.morphAttributes;if((ai.position!==void 0||ai.normal!==void 0||ai.color!==void 0)&&O.update(X,j,cn),(oi||Lt.receiveShadow!==X.receiveShadow)&&(Lt.receiveShadow=X.receiveShadow,me.setValue(D,"receiveShadow",X.receiveShadow)),(W.isMeshStandardMaterial||W.isMeshLambertMaterial||W.isMeshPhongMaterial)&&W.envMap===null&&B.environment!==null&&(Ee.envMapIntensity.value=B.environmentIntensity),Ee.dfgLUT!==void 0&&(Ee.dfgLUT.value=ux()),oi){if(me.setValue(D,"toneMappingExposure",C.toneMappingExposure),Lt.needsLights&&Gd(Ee,qi),Rt&&W.fog===!0&&Ut.refreshFogUniforms(Ee,Rt),Ut.refreshMaterialUniforms(Ee,W,Y,q,S.state.transmissionRenderTarget[w.id]),Lt.needsLights&&Lt.lightProbeGrid){let _e=Lt.lightProbeGrid;Ee.probesSH.value=_e.texture,Ee.probesMin.value.copy(_e.boundingBox.min),Ee.probesMax.value.copy(_e.boundingBox.max),Ee.probesResolution.value.copy(_e.resolution)}Vs.upload(D,O0(Lt),Ee,K)}if(W.isShaderMaterial&&W.uniformsNeedUpdate===!0&&(Vs.upload(D,O0(Lt),Ee,K),W.uniformsNeedUpdate=!1),W.isSpriteMaterial&&me.setValue(D,"center",X.center),me.setValue(D,"modelViewMatrix",X.modelViewMatrix),me.setValue(D,"normalMatrix",X.normalMatrix),me.setValue(D,"modelMatrix",X.matrixWorld),W.uniformsGroups!==void 0){let _e=W.uniformsGroups;for(let li=0,Yi=_e.length;li<Yi;li++){let H0=_e[li];pt.update(H0,cn),pt.bind(H0,cn)}}return cn}function Gd(w,B){w.ambientLightColor.needsUpdate=B,w.lightProbe.needsUpdate=B,w.sunLights.needsUpdate=B,w.sunLightShadows.needsUpdate=B,w.directionalLights.needsUpdate=B,w.directionalLightShadows.needsUpdate=B,w.pointLights.needsUpdate=B,w.pointLightShadows.needsUpdate=B,w.spotLights.needsUpdate=B,w.spotLightShadows.needsUpdate=B,w.rectAreaLights.needsUpdate=B,w.hemisphereLights.needsUpdate=B}function Wd(w){return w.isMeshLambertMaterial||w.isMeshToonMaterial||w.isMeshPhongMaterial||w.isMeshStandardMaterial||w.isShadowMaterial||w.isShaderMaterial&&w.lights===!0}this.getActiveCubeFace=function(){return $},this.getActiveMipmapLevel=function(){return J},this.getRenderTarget=function(){return rt},this.setRenderTargetTextures=function(w,B,j){let W=H.get(w);W.__autoAllocateDepthBuffer=w.resolveDepthBuffer===!1,W.__autoAllocateDepthBuffer===!1&&(W.__useRenderToTexture=!1),H.get(w.texture).__webglTexture=B,H.get(w.depthTexture).__webglTexture=W.__autoAllocateDepthBuffer?void 0:j,W.__hasExternalTextures=!0},this.setRenderTargetFramebuffer=function(w,B){let j=H.get(w);j.__webglFramebuffer=B,j.__useDefaultFramebuffer=B===void 0},this.setRenderTarget=function(w,B=0,j=0){rt=w,$=B,J=j;let W=null,X=!1,Rt=!1;if(w){let Tt=H.get(w);if(Tt.__useDefaultFramebuffer!==void 0){v.bindFramebuffer(D.FRAMEBUFFER,Tt.__webglFramebuffer),U.copy(w.viewport),st.copy(w.scissor),ot=w.scissorTest,v.viewport(U),v.scissor(st),v.setScissorTest(ot),k=-1;return}else if(Tt.__webglFramebuffer===void 0)K.setupRenderTarget(w);else if(Tt.__hasExternalTextures)K.rebindTextures(w,H.get(w.texture).__webglTexture,H.get(w.depthTexture).__webglTexture);else if(w.depthBuffer){let te=w.depthTexture;if(Tt.__boundDepthTexture!==te){if(te!==null&&H.has(te)&&(w.width!==te.image.width||w.height!==te.image.height))throw new Error("THREE.WebGLRenderer: Attached DepthTexture is initialized to the incorrect size.");K.setupDepthRenderbuffer(w)}}let Bt=w.texture;(Bt.isData3DTexture||Bt.isDataArrayTexture||Bt.isCompressedArrayTexture)&&(Rt=!0);let kt=H.get(w).__webglFramebuffer;w.isWebGLCubeRenderTarget?(Array.isArray(kt[B])?W=kt[B][j]:W=kt[B],X=!0):w.samples>0&&K.useMultisampledRTT(w)===!1?W=H.get(w).__webglMultisampledFramebuffer:Array.isArray(kt)?W=kt[j]:W=kt,U.copy(w.viewport),st.copy(w.scissor),ot=w.scissorTest}else U.copy(et).multiplyScalar(Y).floor(),st.copy(_t).multiplyScalar(Y).floor(),ot=Ht;if(j!==0&&(W=z),v.bindFramebuffer(D.FRAMEBUFFER,W)&&v.drawBuffers(w,W),v.viewport(U),v.scissor(st),v.setScissorTest(ot),X){let Tt=H.get(w.texture);D.framebufferTexture2D(D.FRAMEBUFFER,D.COLOR_ATTACHMENT0,D.TEXTURE_CUBE_MAP_POSITIVE_X+B,Tt.__webglTexture,j)}else if(Rt){let Tt=B;for(let Bt=0;Bt<w.textures.length;Bt++){let kt=H.get(w.textures[Bt]);D.framebufferTextureLayer(D.FRAMEBUFFER,D.COLOR_ATTACHMENT0+Bt,kt.__webglTexture,j,Tt)}}else if(w!==null&&j!==0){let Tt=H.get(w.texture);D.framebufferTexture2D(D.FRAMEBUFFER,D.COLOR_ATTACHMENT0,D.TEXTURE_2D,Tt.__webglTexture,j)}k=-1};function k0(w){let B=H.get(w);return(B.__readFormat!==w.format||B.__readType!==w.type)&&(B.__readFormat=w.format,B.__readType=w.type,B.__formatReadable=R.textureFormatReadable(w.format),B.__typeReadable=R.textureTypeReadable(w.type)),B}this.readRenderTargetPixels=function(w,B,j,W,X,Rt,Dt,Tt=0){if(!(w&&w.isWebGLRenderTarget)){$t("WebGLRenderer.readRenderTargetPixels: renderTarget is not THREE.WebGLRenderTarget.");return}let Bt=H.get(w).__webglFramebuffer;if(w.isWebGLCubeRenderTarget&&Dt!==void 0&&(Bt=Bt[Dt]),Bt){v.bindFramebuffer(D.FRAMEBUFFER,Bt);try{let kt=w.textures[Tt],te=kt.format,ne=kt.type;w.textures.length>1&&D.readBuffer(D.COLOR_ATTACHMENT0+Tt);let Ot=k0(kt);if(Ot.__formatReadable===!1){$t("WebGLRenderer.readRenderTargetPixels: renderTarget is not in RGBA or implementation defined format.");return}if(Ot.__typeReadable===!1){$t("WebGLRenderer.readRenderTargetPixels: renderTarget is not in UnsignedByteType or implementation defined type.");return}B>=0&&B<=w.width-W&&j>=0&&j<=w.height-X&&D.readPixels(B,j,W,X,Et.convert(te),Et.convert(ne),Rt)}finally{let kt=rt!==null?H.get(rt).__webglFramebuffer:null;v.bindFramebuffer(D.FRAMEBUFFER,kt)}}},this.readRenderTargetPixelsAsync=async function(w,B,j,W,X,Rt,Dt,Tt=0){if(!(w&&w.isWebGLRenderTarget))throw new Error("THREE.WebGLRenderer.readRenderTargetPixels: renderTarget is not THREE.WebGLRenderTarget.");let Bt=H.get(w).__webglFramebuffer;if(w.isWebGLCubeRenderTarget&&Dt!==void 0&&(Bt=Bt[Dt]),Bt)if(B>=0&&B<=w.width-W&&j>=0&&j<=w.height-X){v.bindFramebuffer(D.FRAMEBUFFER,Bt);let kt=w.textures[Tt],te=kt.format,ne=kt.type;w.textures.length>1&&D.readBuffer(D.COLOR_ATTACHMENT0+Tt);let Ot=k0(kt);if(Ot.__formatReadable===!1)throw new Error("THREE.WebGLRenderer.readRenderTargetPixelsAsync: renderTarget is not in RGBA or implementation defined format.");if(Ot.__typeReadable===!1)throw new Error("THREE.WebGLRenderer.readRenderTargetPixelsAsync: renderTarget is not in UnsignedByteType or implementation defined type.");let ue=D.createBuffer();D.bindBuffer(D.PIXEL_PACK_BUFFER,ue),D.bufferData(D.PIXEL_PACK_BUFFER,Rt.byteLength,D.STREAM_READ),D.readPixels(B,j,W,X,Et.convert(te),Et.convert(ne),0),D.bindBuffer(D.PIXEL_PACK_BUFFER,null);let Ae=rt!==null?H.get(rt).__webglFramebuffer:null;v.bindFramebuffer(D.FRAMEBUFFER,Ae);let be=D.fenceSync(D.SYNC_GPU_COMMANDS_COMPLETE,0);return D.flush(),await th(D,be,4),D.bindBuffer(D.PIXEL_PACK_BUFFER,ue),D.getBufferSubData(D.PIXEL_PACK_BUFFER,0,Rt),D.bindBuffer(D.PIXEL_PACK_BUFFER,null),D.deleteBuffer(ue),D.deleteSync(be),Rt}else throw new Error("THREE.WebGLRenderer.readRenderTargetPixelsAsync: requested read bounds are out of range.")},this.copyFramebufferToTexture=function(w,B=null,j=0){let W=Math.pow(2,-j),X=Math.floor(w.image.width*W),Rt=Math.floor(w.image.height*W),Dt=B!==null?B.x:0,Tt=B!==null?B.y:0;K.setTexture2D(w,0),D.copyTexSubImage2D(D.TEXTURE_2D,j,0,0,Dt,Tt,X,Rt),v.unbindTexture()},this.copyTextureToTexture=function(w,B,j=null,W=null,X=0,Rt=0){let Dt,Tt,Bt,kt,te,ne,Ot,ue,Ae,be=w.isCompressedTexture?w.mipmaps[Rt]:w.image;if(j!==null)Dt=j.max.x-j.min.x,Tt=j.max.y-j.min.y,Bt=j.isBox3?j.max.z-j.min.z:1,kt=j.min.x,te=j.min.y,ne=j.isBox3?j.min.z:0;else{let Ee=Math.pow(2,-X);Dt=Math.floor(be.width*Ee),Tt=Math.floor(be.height*Ee),w.isDataArrayTexture?Bt=be.depth:w.isData3DTexture?Bt=Math.floor(be.depth*Ee):Bt=1,kt=0,te=0,ne=0}W!==null?(Ot=W.x,ue=W.y,Ae=W.z):(Ot=0,ue=0,Ae=0);let ge=Et.convert(B.format),He=Et.convert(B.type),Lt;B.isData3DTexture?(K.setTexture3D(B,0),Lt=D.TEXTURE_3D):B.isDataArrayTexture||B.isCompressedArrayTexture?(K.setTexture2DArray(B,0),Lt=D.TEXTURE_2D_ARRAY):(K.setTexture2D(B,0),Lt=D.TEXTURE_2D),v.activeTexture(D.TEXTURE0),v.pixelStorei(D.UNPACK_FLIP_Y_WEBGL,B.flipY),v.pixelStorei(D.UNPACK_PREMULTIPLY_ALPHA_WEBGL,B.premultiplyAlpha),v.pixelStorei(D.UNPACK_ALIGNMENT,B.unpackAlignment);let $e=v.getParameter(D.UNPACK_ROW_LENGTH),ae=v.getParameter(D.UNPACK_IMAGE_HEIGHT),cn=v.getParameter(D.UNPACK_SKIP_PIXELS),Rn=v.getParameter(D.UNPACK_SKIP_ROWS),oi=v.getParameter(D.UNPACK_SKIP_IMAGES);v.pixelStorei(D.UNPACK_ROW_LENGTH,be.width),v.pixelStorei(D.UNPACK_IMAGE_HEIGHT,be.height),v.pixelStorei(D.UNPACK_SKIP_PIXELS,kt),v.pixelStorei(D.UNPACK_SKIP_ROWS,te),v.pixelStorei(D.UNPACK_SKIP_IMAGES,ne);let qi=w.isDataArrayTexture||w.isData3DTexture,me=B.isDataArrayTexture||B.isData3DTexture;if(w.isDepthTexture){let Ee=H.get(w),ai=H.get(B),_e=H.get(Ee.__renderTarget),li=H.get(ai.__renderTarget);v.bindFramebuffer(D.READ_FRAMEBUFFER,_e.__webglFramebuffer),v.bindFramebuffer(D.DRAW_FRAMEBUFFER,li.__webglFramebuffer);for(let Yi=0;Yi<Bt;Yi++)qi&&(D.framebufferTextureLayer(D.READ_FRAMEBUFFER,D.COLOR_ATTACHMENT0,H.get(w).__webglTexture,X,ne+Yi),D.framebufferTextureLayer(D.DRAW_FRAMEBUFFER,D.COLOR_ATTACHMENT0,H.get(B).__webglTexture,Rt,Ae+Yi)),D.blitFramebuffer(kt,te,Dt,Tt,Ot,ue,Dt,Tt,D.DEPTH_BUFFER_BIT,D.NEAREST);v.bindFramebuffer(D.READ_FRAMEBUFFER,null),v.bindFramebuffer(D.DRAW_FRAMEBUFFER,null)}else if(X!==0||w.isRenderTargetTexture||H.has(w)){let Ee=H.get(w),ai=H.get(B);v.bindFramebuffer(D.READ_FRAMEBUFFER,L),v.bindFramebuffer(D.DRAW_FRAMEBUFFER,V);for(let _e=0;_e<Bt;_e++)qi?D.framebufferTextureLayer(D.READ_FRAMEBUFFER,D.COLOR_ATTACHMENT0,Ee.__webglTexture,X,ne+_e):D.framebufferTexture2D(D.READ_FRAMEBUFFER,D.COLOR_ATTACHMENT0,D.TEXTURE_2D,Ee.__webglTexture,X),me?D.framebufferTextureLayer(D.DRAW_FRAMEBUFFER,D.COLOR_ATTACHMENT0,ai.__webglTexture,Rt,Ae+_e):D.framebufferTexture2D(D.DRAW_FRAMEBUFFER,D.COLOR_ATTACHMENT0,D.TEXTURE_2D,ai.__webglTexture,Rt),X!==0?D.blitFramebuffer(kt,te,Dt,Tt,Ot,ue,Dt,Tt,D.COLOR_BUFFER_BIT,D.NEAREST):me?D.copyTexSubImage3D(Lt,Rt,Ot,ue,Ae+_e,kt,te,Dt,Tt):D.copyTexSubImage2D(Lt,Rt,Ot,ue,kt,te,Dt,Tt);v.bindFramebuffer(D.READ_FRAMEBUFFER,null),v.bindFramebuffer(D.DRAW_FRAMEBUFFER,null)}else me?w.isDataTexture||w.isData3DTexture?D.texSubImage3D(Lt,Rt,Ot,ue,Ae,Dt,Tt,Bt,ge,He,be.data):B.isCompressedArrayTexture?D.compressedTexSubImage3D(Lt,Rt,Ot,ue,Ae,Dt,Tt,Bt,ge,be.data):D.texSubImage3D(Lt,Rt,Ot,ue,Ae,Dt,Tt,Bt,ge,He,be):w.isDataTexture?D.texSubImage2D(D.TEXTURE_2D,Rt,Ot,ue,Dt,Tt,ge,He,be.data):w.isCompressedTexture?D.compressedTexSubImage2D(D.TEXTURE_2D,Rt,Ot,ue,be.width,be.height,ge,be.data):D.texSubImage2D(D.TEXTURE_2D,Rt,Ot,ue,Dt,Tt,ge,He,be);v.pixelStorei(D.UNPACK_ROW_LENGTH,$e),v.pixelStorei(D.UNPACK_IMAGE_HEIGHT,ae),v.pixelStorei(D.UNPACK_SKIP_PIXELS,cn),v.pixelStorei(D.UNPACK_SKIP_ROWS,Rn),v.pixelStorei(D.UNPACK_SKIP_IMAGES,oi),Rt===0&&B.generateMipmaps&&D.generateMipmap(Lt),v.unbindTexture()},this.initRenderTarget=function(w){H.get(w).__webglFramebuffer===void 0&&K.setupRenderTarget(w)},this.initTexture=function(w){w.isCubeTexture?K.setTextureCube(w,0):w.isData3DTexture?K.setTexture3D(w,0):w.isDataArrayTexture||w.isCompressedArrayTexture?K.setTexture2DArray(w,0):K.setTexture2D(w,0),v.unbindTexture()},this.resetState=function(){$=0,J=0,rt=null,v.reset(),Ct.reset()},typeof __THREE_DEVTOOLS__<"u"&&__THREE_DEVTOOLS__.dispatchEvent(new CustomEvent("observe",{detail:this}))}get coordinateSystem(){return vn}get outputColorSpace(){return this._outputColorSpace}set outputColorSpace(t){this._outputColorSpace=t;let e=this.getContext();e.drawingBufferColorSpace=ie._getDrawingBufferColorSpace(t),e.unpackColorSpace=ie._getUnpackColorSpace()}};function bl(i,t=!1){let e=i[0].index!==null,n=new Set(Object.keys(i[0].attributes)),s=new Set(Object.keys(i[0].morphAttributes)),r={},o={},a=i[0].morphTargetsRelative,l=new fe,c=0;for(let d=0;d<i.length;++d){let h=i[d],u=0;if(e!==(h.index!==null))return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index "+d+". All geometries must have compatible attributes; make sure index attribute exists among all geometries, or in none of them."),null;for(let f in h.attributes){if(!n.has(f))return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index "+d+'. All geometries must have compatible attributes; make sure "'+f+'" attribute exists among all geometries, or in none of them.'),null;r[f]===void 0&&(r[f]=[]),r[f].push(h.attributes[f]),u++}if(u!==n.size)return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index "+d+". Make sure all geometries have the same number of attributes."),null;if(a!==h.morphTargetsRelative)return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index "+d+". .morphTargetsRelative must be consistent throughout all geometries."),null;for(let f in h.morphAttributes){if(!s.has(f))return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index "+d+".  .morphAttributes must be consistent throughout all geometries."),null;o[f]===void 0&&(o[f]=[]),o[f].push(h.morphAttributes[f])}if(t){let f;if(e)f=h.index.count;else if(h.attributes.position!==void 0)f=h.attributes.position.count;else return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed with geometry at index "+d+". The geometry must have either an index or a position attribute"),null;l.addGroup(c,f,d),c+=f}}if(e){let d=0,h=[];for(let u=0;u<i.length;++u){let f=i[u].index;for(let m=0;m<f.count;++m)h.push(f.getX(m)+d);d+=i[u].attributes.position.count}l.setIndex(h)}for(let d in r){let h=Oh(r[d]);if(!h)return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the "+d+" attribute."),null;l.setAttribute(d,h)}for(let d in o){let h=o[d][0].length;if(h!==0){l.morphAttributes=l.morphAttributes||{},l.morphAttributes[d]=[];for(let u=0;u<h;++u){let f=[];for(let y=0;y<o[d].length;++y)f.push(o[d][y][u]);let m=Oh(f);if(!m)return console.error("THREE.BufferGeometryUtils: .mergeGeometries() failed while trying to merge the "+d+" morphAttribute."),null;l.morphAttributes[d].push(m)}}}return l}function Oh(i){let t,e,n,s=-1,r=0;for(let c=0;c<i.length;++c){let d=i[c];if(t===void 0&&(t=d.array.constructor),t!==d.array.constructor)return console.error("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.array must be of consistent array types across matching attributes."),null;if(e===void 0&&(e=d.itemSize),e!==d.itemSize)return console.error("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.itemSize must be consistent across matching attributes."),null;if(n===void 0&&(n=d.normalized),n!==d.normalized)return console.error("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.normalized must be consistent across matching attributes."),null;if(s===-1&&(s=d.gpuType),s!==d.gpuType)return console.error("THREE.BufferGeometryUtils: .mergeAttributes() failed. BufferAttribute.gpuType must be consistent across matching attributes."),null;r+=d.count*e}let o=new t(r),a=new Ke(o,e,n),l=0;for(let c=0;c<i.length;++c){let d=i[c];if(d.isInterleavedBufferAttribute){let h=l/e;for(let u=0,f=d.count;u<f;u++)for(let m=0;m<e;m++){let y=d.getComponent(u,m);a.setComponent(u+h,m,y)}}else o.set(d.array,l);l+=d.count*e}return s!==void 0&&(a.gpuType=s),a}var lo={falcon9:{id:"falcon9",shape:"falcon9",atlas:{w:852,h:1024,cap:[.993,.9941,.9977,.998]},parts:[{name:"core",uv:[0,0,.9014,1],top:1.6,end:-1.1295,profile:[[1.6,.018],[1.5886,.0552],[1.5771,.0765],[1.5657,.0934],[1.5543,.1083],[1.5429,.1218],[1.5314,.1343],[1.52,.1459],[1.5086,.1566],[1.4971,.1664],[1.4857,.1756],[1.4743,.1839],[1.4629,.1914],[1.4514,.1981],[1.44,.2041],[1.4286,.2094],[1.4171,.2139],[1.4057,.2178],[1.3943,.2211],[1.3829,.2238],[1.3714,.226],[1.36,.2275],[1.3486,.2282],[1.3371,.2287],[1.3257,.229],[1.3143,.2291],[1.3029,.2291],[1.2914,.229],[1.28,.2289],[1.2686,.2287],[1.2571,.2286],[1.2457,.2284],[1.2343,.2282],[1.2229,.2281],[1.2114,.2279],[1.2,.2278],[1.1886,.2278],[1.1771,.2281],[1.1657,.2285],[1.1543,.2284],[1.1429,.2281],[1.1314,.228],[1.12,.228],[1.1086,.228],[1.0971,.2279],[1.0857,.2277],[1.0743,.2275],[1.0629,.2274],[1.0514,.2271],[1.04,.2264],[1.0286,.2247],[1.0171,.2213],[1.0057,.216],[.9943,.2087],[.9829,.2001],[.9714,.1909],[.96,.1818],[.9486,.1735],[.9371,.1672],[.9257,.1629],[.9143,.1598],[.9029,.1574],[.8914,.1563],[.88,.1559],[.8686,.1557],[.8571,.1557],[.8457,.156],[.8343,.1564],[.8229,.1567],[.8114,.1568],[.8,.1567],[.7886,.1566],[.7771,.1567],[.7657,.157],[.7543,.1575],[.7429,.1576],[.7314,.1576],[.72,.1575],[.7086,.1574],[.6971,.1574],[.6857,.1576],[.6743,.1577],[.6629,.1575],[.6514,.157],[.64,.1568],[.6286,.1566],[.6171,.1565],[.6057,.1564],[.5943,.1564],[.5829,.1568],[.5714,.1589],[.56,.1642],[.5486,.1742],[.5371,.1896],[.5257,.2095],[.5143,.2305],[.5029,.2478],[.4914,.2566],[.48,.2521],[.4686,.232],[.4571,.2026],[.4457,.1795],[.4343,.1697],[.4229,.1675],[.4114,.1671],[.4,.1666],[.3886,.1659],[.3771,.1655],[.3657,.1652],[.3543,.1651],[.3429,.165],[.3314,.1649],[.32,.1648],[.3086,.1646],[.2971,.1645],[.2857,.1644],[.2743,.1643],[.2629,.1642],[.2514,.164],[.24,.164],[.2286,.1638],[.2171,.1637],[.2057,.1636],[.1943,.1636],[.1829,.1639],[.1714,.1645],[.16,.1653],[.1486,.1659],[.1371,.166],[.1257,.1659],[.1143,.1658],[.1029,.1657],[.0914,.1656],[.08,.1655],[.0686,.1654],[.0571,.1653],[.0457,.1651],[.0343,.165],[.0229,.1649],[.0114,.1648],[0,.1647],[-.0114,.1646],[-.0229,.1645],[-.0343,.1644],[-.0457,.1642],[-.0571,.1641],[-.0686,.164],[-.08,.164],[-.0914,.164],[-.1029,.1642],[-.1143,.1645],[-.1257,.1645],[-.1371,.1643],[-.1486,.1643],[-.16,.1646],[-.1714,.165],[-.1829,.1655],[-.1943,.1657],[-.2057,.1657],[-.2171,.1656],[-.2286,.1655],[-.24,.1654],[-.2514,.1653],[-.2629,.1652],[-.2743,.1651],[-.2857,.165],[-.2971,.1649],[-.3086,.1647],[-.32,.1646],[-.3314,.1645],[-.3429,.1644],[-.3543,.1643],[-.3657,.1644],[-.3771,.165],[-.3886,.1666],[-.4,.1684],[-.4114,.1694],[-.4229,.1696],[-.4343,.1696],[-.4457,.1695],[-.4571,.1694],[-.4686,.1692],[-.48,.1692],[-.4914,.169],[-.5029,.1689],[-.5143,.1688],[-.5257,.1687],[-.5371,.1686],[-.5486,.1685],[-.56,.1683],[-.5714,.1682],[-.5829,.1681],[-.5943,.168],[-.6057,.1679],[-.6171,.1678],[-.6286,.1677],[-.64,.1676],[-.6514,.1675],[-.6629,.1673],[-.6743,.1673],[-.6857,.1671],[-.6971,.167],[-.7086,.1669],[-.72,.1668],[-.7314,.1667],[-.7429,.1666],[-.7543,.1665],[-.7657,.1664],[-.7771,.1663],[-.7886,.1661],[-.8,.166],[-.8114,.1659],[-.8229,.1658],[-.8343,.1657],[-.8457,.1656],[-.8571,.1655],[-.8686,.1654],[-.88,.1653],[-.8914,.1652],[-.9029,.1651],[-.9143,.165],[-.9257,.1649],[-.9371,.1647],[-.9486,.1646],[-.96,.1645],[-.9714,.1644],[-.9829,.1643],[-.9943,.1642],[-1.0057,.1641],[-1.0171,.164],[-1.0286,.1639],[-1.04,.1638],[-1.0514,.1637],[-1.0629,.1636],[-1.0743,.1635],[-1.0857,.1634],[-1.0971,.1633],[-1.1086,.1631],[-1.12,.1631],[-1.1276,.163]],at:[[0,0]],fins:[{side:-1,uv:[.9014,.6426,.9894,1],x0:-.2226,x1:0,y0:-.4381,y1:-1.1352,outline:[[-.4381,.1721,.1662],[-.4438,.1751,.1662],[-.4495,.1751,.1662],[-.4552,.1751,.1662],[-.461,.1781,.1662],[-.4667,.1781,.1662],[-.4724,.1781,.1662],[-.4781,.1781,.1662],[-.4838,.181,.1662],[-.4895,.181,.1662],[-.4952,.181,.1662],[-.501,.181,.1662],[-.5067,.181,.1662],[-.5124,.184,.1662],[-.5181,.184,.1662],[-.5238,.184,.1662],[-.5295,.184,.1662],[-.5352,.184,.1662],[-.541,.187,.1662],[-.5467,.187,.1662],[-.5524,.187,.1662],[-.5581,.1899,.1662],[-.5638,.1899,.1662],[-.5695,.1899,.1662],[-.5752,.1899,.1662],[-.581,.1899,.1662],[-.5867,.187,.1662],[-.5924,.1899,.1662],[-.5981,.1899,.1662],[-.6038,.1899,.1662],[-.6095,.1899,.1662],[-.6152,.1899,.1662],[-.621,.1899,.1662],[-.6267,.1899,.1662],[-.6324,.1899,.1662],[-.6381,.1899,.1662],[-.6438,.1899,.1662],[-.6495,.1899,.1662],[-.6552,.1899,.1662],[-.661,.1929,.1662],[-.6667,.1929,.1662],[-.6724,.1929,.1662],[-.6781,.1929,.1662],[-.6838,.1929,.1662],[-.6895,.1929,.1662],[-.6952,.1929,.1662],[-.701,.1929,.1662],[-.7067,.1959,.1662],[-.7124,.1959,.1662],[-.7181,.1959,.1662],[-.7238,.1959,.1662],[-.7295,.1959,.1662],[-.7352,.1959,.1662],[-.741,.1959,.1662],[-.7467,.1959,.1662],[-.7524,.1959,.1662],[-.7581,.1988,.1662],[-.7638,.1988,.1662],[-.7695,.1988,.1662],[-.7752,.1988,.1662],[-.781,.1988,.1662],[-.7867,.1988,.1662],[-.7924,.1988,.1662],[-.7981,.1988,.1662],[-.8038,.2018,.1662],[-.8095,.2018,.1662],[-.8152,.2018,.1662],[-.821,.2018,.1662],[-.8267,.2018,.1662],[-.8324,.2018,.1662],[-.8381,.2018,.1662],[-.8438,.2018,.1662],[-.8495,.2018,.1662],[-.8552,.2018,.1662],[-.861,.2047,.1662],[-.8667,.2047,.1662],[-.8724,.2047,.1662],[-.8781,.2047,.1662],[-.8838,.2047,.1662],[-.8895,.2047,.1662],[-.8952,.2047,.1662],[-.901,.2077,.1662],[-.9067,.2077,.1662],[-.9124,.2077,.1662],[-.9181,.2077,.1662],[-.9238,.2077,.1662],[-.9295,.2077,.1662],[-.9352,.2077,.1662],[-.941,.2077,.1662],[-.9467,.2107,.1662],[-.9524,.2107,.1662],[-.9581,.2107,.1662],[-.9638,.2107,.1662],[-.9695,.2107,.1662],[-.9752,.2107,.1662],[-.981,.2107,.1662],[-.9867,.2136,.1662],[-.9924,.2136,.1662],[-.9981,.2136,.1662],[-1.0038,.2136,.1662],[-1.0095,.2136,.1662],[-1.0152,.2136,.1662],[-1.021,.2166,.1662],[-1.0267,.2196,.1662],[-1.0324,.2196,.1662],[-1.0381,.2196,.1662],[-1.0438,.2107,.1662],[-1.0495,.2047,.1662],[-1.0552,.1988,.1662],[-1.061,.1988,.1662],[-1.0667,.1988,.1662],[-1.0724,.2018,.1662],[-1.0781,.2018,.1662],[-1.0838,.2018,.1662],[-1.0895,.2018,.1662],[-1.0952,.2018,.1662],[-1.101,.2047,.1662],[-1.1067,.2047,.1662],[-1.1124,.2047,.1662],[-1.1181,.2047,.1662],[-1.1238,.1988,.1662],[-1.1295,.1899,.1662],[-1.1333,.184,.1662]]},{side:1,uv:[.9014,.2832,.9906,.6406],x0:0,x1:.2255,y0:-.4381,y1:-1.1352,outline:[[-.4381,.1721,.1662],[-.4438,.1751,.1662],[-.4495,.1751,.1662],[-.4552,.1751,.1662],[-.461,.1781,.1662],[-.4667,.1781,.1662],[-.4724,.1781,.1662],[-.4781,.1781,.1662],[-.4838,.181,.1662],[-.4895,.181,.1662],[-.4952,.181,.1662],[-.501,.181,.1662],[-.5067,.184,.1662],[-.5124,.184,.1662],[-.5181,.184,.1662],[-.5238,.184,.1662],[-.5295,.184,.1662],[-.5352,.187,.1662],[-.541,.187,.1662],[-.5467,.187,.1662],[-.5524,.1899,.1662],[-.5581,.1929,.1662],[-.5638,.1929,.1662],[-.5695,.1929,.1662],[-.5752,.1899,.1662],[-.581,.1899,.1662],[-.5867,.1899,.1662],[-.5924,.1899,.1662],[-.5981,.1899,.1662],[-.6038,.1899,.1662],[-.6095,.1929,.1662],[-.6152,.1929,.1662],[-.621,.1929,.1662],[-.6267,.1929,.1662],[-.6324,.1929,.1662],[-.6381,.1929,.1662],[-.6438,.1929,.1662],[-.6495,.1929,.1662],[-.6552,.1929,.1662],[-.661,.1929,.1662],[-.6667,.1959,.1662],[-.6724,.1959,.1662],[-.6781,.1959,.1662],[-.6838,.1959,.1662],[-.6895,.1959,.1662],[-.6952,.1959,.1662],[-.701,.1959,.1662],[-.7067,.1959,.1662],[-.7124,.1959,.1662],[-.7181,.1959,.1662],[-.7238,.1988,.1662],[-.7295,.1988,.1662],[-.7352,.1988,.1662],[-.741,.1988,.1662],[-.7467,.1988,.1662],[-.7524,.1988,.1662],[-.7581,.1988,.1662],[-.7638,.2018,.1662],[-.7695,.2018,.1662],[-.7752,.2018,.1662],[-.781,.2018,.1662],[-.7867,.2018,.1662],[-.7924,.2018,.1662],[-.7981,.2018,.1662],[-.8038,.2018,.1662],[-.8095,.2047,.1662],[-.8152,.2047,.1662],[-.821,.2047,.1662],[-.8267,.2047,.1662],[-.8324,.2047,.1662],[-.8381,.2047,.1662],[-.8438,.2047,.1662],[-.8495,.2077,.1662],[-.8552,.2077,.1662],[-.861,.2077,.1662],[-.8667,.2077,.1662],[-.8724,.2077,.1662],[-.8781,.2077,.1662],[-.8838,.2077,.1662],[-.8895,.2107,.1662],[-.8952,.2107,.1662],[-.901,.2107,.1662],[-.9067,.2107,.1662],[-.9124,.2107,.1662],[-.9181,.2107,.1662],[-.9238,.2107,.1662],[-.9295,.2136,.1662],[-.9352,.2136,.1662],[-.941,.2136,.1662],[-.9467,.2136,.1662],[-.9524,.2136,.1662],[-.9581,.2136,.1662],[-.9638,.2136,.1662],[-.9695,.2166,.1662],[-.9752,.2166,.1662],[-.981,.2166,.1662],[-.9867,.2166,.1662],[-.9924,.2166,.1662],[-.9981,.2196,.1662],[-1.0038,.2196,.1662],[-1.0095,.2196,.1662],[-1.0152,.2225,.1662],[-1.021,.2225,.1662],[-1.0267,.2225,.1662],[-1.0324,.2225,.1662],[-1.0381,.2225,.1662],[-1.0438,.2166,.1662],[-1.0495,.2107,.1662],[-1.0552,.2018,.1662],[-1.061,.2018,.1662],[-1.0667,.2018,.1662],[-1.0724,.2047,.1662],[-1.0781,.2047,.1662],[-1.0838,.2047,.1662],[-1.0895,.2047,.1662],[-1.0952,.2047,.1662],[-1.101,.2047,.1662],[-1.1067,.2047,.1662],[-1.1124,.2047,.1662],[-1.1181,.2047,.1662],[-1.1238,.2047,.1662],[-1.1295,.1959,.1662],[-1.1333,.1899,.1662]]}],finsAround:4,finsFrom:null,engines:{ring:8,centre:!0,f:.34,colour:[32,26,19],profile:[[-1.1295,.1892],[-1.1333,.1833],[-1.1371,.1803],[-1.141,.1818],[-1.1448,.1817],[-1.1486,.1846],[-1.1524,.186],[-1.1562,.1874],[-1.16,.1888],[-1.1638,.1902],[-1.1676,.1917],[-1.1714,.1931],[-1.1752,.1945],[-1.179,.1959],[-1.1829,.1973],[-1.1867,.1987],[-1.1905,.2001],[-1.1943,.2001],[-1.1981,.2015],[-1.2019,.2029],[-1.2057,.2028],[-1.2095,.1984],[-1.2133,.1854],[-1.2171,.1506],[-1.221,.1505],[-1.2248,.1476],[-1.2286,.1302],[-1.2324,.055],[-1.2362,.0521],[-1.24,.0405]]}}],badge:{y:.9137,d:.2397,r:.1598},band:[.7607,.7796],head:{top:1.6,cut:1.0666,mean:.7703,r:.2696}},falconHeavy:{id:"falcon-heavy",shape:"falconHeavy",atlas:{w:1236,h:1024,cap:[.9951,.9941,.9984,.998]},parts:[{name:"core",uv:[0,0,.6214,1],top:1.6,end:-1.1103,profile:[[1.6,.0148],[1.5884,.0342],[1.5768,.0518],[1.5652,.0675],[1.5535,.0822],[1.5419,.0952],[1.5303,.1071],[1.5187,.1182],[1.5071,.1283],[1.4955,.1375],[1.4838,.1459],[1.4722,.1535],[1.4606,.1604],[1.449,.1666],[1.4374,.1721],[1.4258,.1771],[1.4142,.1814],[1.4025,.1851],[1.3909,.1882],[1.3793,.1907],[1.3677,.1927],[1.3561,.1942],[1.3445,.1952],[1.3328,.1959],[1.3212,.1961],[1.3096,.1961],[1.298,.196],[1.2864,.1959],[1.2748,.1958],[1.2631,.1957],[1.2515,.1956],[1.2399,.1955],[1.2283,.1955],[1.2167,.1958],[1.2051,.1962],[1.1935,.1964],[1.1818,.1964],[1.1702,.1963],[1.1586,.1962],[1.147,.1961],[1.1354,.196],[1.1238,.1959],[1.1121,.1958],[1.1005,.1957],[1.0889,.1956],[1.0773,.1955],[1.0657,.1954],[1.0541,.1953],[1.0425,.1952],[1.0308,.1951],[1.0192,.195],[1.0076,.1948],[.996,.1946],[.9844,.1938],[.9728,.192],[.9611,.1887],[.9495,.1842],[.9379,.1788],[.9263,.1731],[.9147,.1673],[.9031,.1617],[.8915,.1567],[.8798,.1525],[.8682,.1495],[.8566,.1479],[.845,.1473],[.8334,.1472],[.8218,.1471],[.8101,.147],[.7985,.1469],[.7869,.1469],[.7753,.1468],[.7637,.1467],[.7521,.1467],[.7404,.1468],[.7288,.1469],[.7172,.1471],[.7056,.1473],[.694,.1476],[.6824,.1479],[.6708,.1483],[.6591,.1487],[.6475,.1491],[.6359,.1496],[.6243,.1501],[.6127,.1507],[.6011,.1513],[.5894,.1519],[.5778,.1526],[.5662,.1533],[.5546,.1539],[.543,.1546],[.5314,.1554],[.5198,.1561],[.5081,.1568],[.4965,.1575],[.4849,.1583],[.4733,.159],[.4617,.1598],[.4501,.1605],[.4384,.1613],[.4268,.162],[.4152,.1627],[.4036,.1634],[.392,.164],[.3804,.1646],[.3688,.1651],[.3571,.1655],[.3455,.1659],[.3339,.1663],[.3223,.1664],[.3107,.1663],[.2991,.1662],[.2874,.1662],[.2758,.1661],[.2642,.166],[.2526,.1659],[.241,.1658],[.2294,.1657],[.2178,.1657],[.2061,.1656],[.1945,.1655],[.1829,.1654],[.1713,.1653],[.1597,.1653],[.1481,.1652],[.1364,.1651],[.1248,.1651],[.1132,.1653],[.1016,.1657],[.09,.1657],[.0784,.1655],[.0667,.1653],[.0551,.1654],[.0435,.1657],[.0319,.1658],[.0203,.1659],[.0087,.1663],[-.0029,.1666],[-.0146,.1667],[-.0262,.1667],[-.0378,.1666],[-.0494,.1665],[-.061,.1664],[-.0726,.1664],[-.0843,.1663],[-.0959,.1662],[-.1075,.1661],[-.1191,.166],[-.1307,.1659],[-.1423,.1659],[-.1539,.1658],[-.1656,.1657],[-.1772,.1656],[-.1888,.1656],[-.2004,.1657],[-.212,.1661],[-.2236,.1664],[-.2353,.1665],[-.2469,.1665],[-.2585,.1664],[-.2701,.1663],[-.2817,.1662],[-.2933,.1662],[-.3049,.1661],[-.3166,.166],[-.3282,.1659],[-.3398,.1658],[-.3514,.1657],[-.363,.1657],[-.3746,.1656],[-.3863,.1655],[-.3979,.1654],[-.4095,.1653],[-.4211,.1653],[-.4327,.1652],[-.4443,.1651],[-.456,.1651],[-.4676,.1653],[-.4792,.1656],[-.4908,.1659],[-.5024,.166],[-.514,.166],[-.5256,.1659],[-.5373,.1658],[-.5489,.1657],[-.5605,.1656],[-.5721,.1656],[-.5837,.1655],[-.5953,.1654],[-.607,.1653],[-.6186,.1652],[-.6302,.1651],[-.6418,.1651],[-.6534,.165],[-.665,.1649],[-.6766,.1648],[-.6883,.1648],[-.6999,.1647],[-.7115,.1646],[-.7231,.1645],[-.7347,.1644],[-.7463,.1643],[-.758,.1643],[-.7696,.1642],[-.7812,.1641],[-.7928,.164],[-.8044,.1639],[-.816,.1639],[-.8276,.1638],[-.8393,.1637],[-.8509,.1636],[-.8625,.1636],[-.8741,.1635],[-.8857,.1634],[-.8973,.1633],[-.909,.1632],[-.9206,.1631],[-.9322,.1631],[-.9438,.163],[-.9554,.1629],[-.967,.1628],[-.9787,.1628],[-.9903,.1627],[-1.0019,.1626],[-1.0135,.1625],[-1.0251,.1625],[-1.0367,.1624],[-1.0483,.1623],[-1.06,.1622],[-1.0716,.1621],[-1.0832,.1621],[-1.0948,.162],[-1.1064,.1619],[-1.1103,.1619]],at:[[0,0]],fins:[],finsAround:0,finsFrom:"booster",engines:{ring:8,centre:!0,f:.34,colour:[57,54,51],profile:[[-1.1103,.1592],[-1.1142,.1579],[-1.118,.1578],[-1.1219,.1578],[-1.1258,.1591],[-1.1297,.1591],[-1.1335,.1591],[-1.1374,.159],[-1.1413,.1564],[-1.1451,.1484],[-1.149,.1404],[-1.1529,.1377],[-1.1568,.1377],[-1.1606,.1377],[-1.1645,.1403],[-1.1684,.143],[-1.1722,.1456],[-1.1761,.1456],[-1.18,.1482],[-1.1839,.1508],[-1.1877,.1508],[-1.1916,.1534],[-1.1955,.1547],[-1.1993,.156],[-1.2032,.1586],[-1.2071,.1586],[-1.211,.1612],[-1.2148,.1625],[-1.2187,.1638],[-1.2226,.1664],[-1.2264,.1637],[-1.2303,.1479],[-1.2342,.1307],[-1.2381,.1069]]}},{name:"booster",uv:[.6214,.0498,.932,1],top:.7714,end:-1.1103,profile:[[.7714,.0142],[.7598,.0316],[.7482,.0465],[.7366,.0588],[.725,.0697],[.7133,.0796],[.7017,.0886],[.6901,.0969],[.6785,.1045],[.6669,.1114],[.6553,.1178],[.6437,.1235],[.632,.1286],[.6204,.1332],[.6088,.1371],[.5972,.1406],[.5856,.1436],[.574,.146],[.5623,.1478],[.5507,.1495],[.5391,.1512],[.5275,.1533],[.5159,.1559],[.5043,.1589],[.4927,.1618],[.481,.1646],[.4694,.1669],[.4578,.1685],[.4462,.1692],[.4346,.1687],[.423,.1671],[.4113,.1646],[.3997,.1616],[.3881,.158],[.3765,.1553],[.3649,.1542],[.3533,.1539],[.3416,.1537],[.33,.1533],[.3184,.1527],[.3068,.1523],[.2952,.1522],[.2836,.1521],[.272,.152],[.2603,.1519],[.2487,.1518],[.2371,.1519],[.2255,.1521],[.2139,.1525],[.2023,.1528],[.1906,.1528],[.179,.1528],[.1674,.1527],[.1558,.1526],[.1442,.1525],[.1326,.1525],[.121,.1524],[.1093,.1523],[.0977,.1522],[.0861,.1522],[.0745,.1523],[.0629,.1527],[.0513,.153],[.0396,.1532],[.028,.1532],[.0164,.1531],[.0048,.1529],[-.0068,.1526],[-.0184,.1521],[-.03,.1516],[-.0417,.1514],[-.0533,.1513],[-.0649,.1514],[-.0765,.1517],[-.0881,.152],[-.0997,.1522],[-.1114,.1522],[-.123,.1522],[-.1346,.1521],[-.1462,.152],[-.1578,.1519],[-.1694,.1519],[-.181,.1518],[-.1927,.1517],[-.2043,.1516],[-.2159,.1517],[-.2275,.1519],[-.2391,.1523],[-.2507,.1526],[-.2624,.1526],[-.274,.1526],[-.2856,.1525],[-.2972,.1524],[-.3088,.1523],[-.3204,.1519],[-.3321,.1515],[-.3437,.151],[-.3553,.1508],[-.3669,.1509],[-.3785,.1512],[-.3901,.1516],[-.4017,.1517],[-.4134,.1516],[-.425,.1516],[-.4366,.1516],[-.4482,.1519],[-.4598,.1528],[-.4714,.1539],[-.4831,.1548],[-.4947,.1551],[-.5063,.1551],[-.5179,.1551],[-.5295,.155],[-.5411,.1549],[-.5527,.1548],[-.5644,.1547],[-.576,.1547],[-.5876,.1546],[-.5992,.1545],[-.6108,.1544],[-.6224,.1544],[-.6341,.1543],[-.6457,.1542],[-.6573,.1541],[-.6689,.1541],[-.6805,.154],[-.6921,.1539],[-.7037,.1538],[-.7154,.1538],[-.727,.1537],[-.7386,.1536],[-.7502,.1536],[-.7618,.1535],[-.7734,.1534],[-.7851,.1533],[-.7967,.1533],[-.8083,.1532],[-.8199,.1531],[-.8315,.153],[-.8431,.1529],[-.8548,.1529],[-.8664,.1528],[-.878,.1527],[-.8896,.1526],[-.9012,.1526],[-.9128,.1525],[-.9244,.1524],[-.9361,.1524],[-.9477,.1523],[-.9593,.1522],[-.9709,.1521],[-.9825,.1521],[-.9941,.152],[-1.0058,.1519],[-1.0174,.1518],[-1.029,.1518],[-1.0406,.1517],[-1.0522,.1516],[-1.0638,.1516],[-1.0754,.1515],[-1.0871,.1514],[-1.0987,.1513],[-1.1103,.1513]],at:[[-1.5708,.3464],[1.5708,.3464]],fins:[{side:-1,uv:[.932,.709,.9935,1],x0:-.2041,x1:0,y0:-.5392,y1:-1.1161,outline:[[-.5392,.1584,.1531],[-.545,.1611,.1531],[-.5508,.1638,.1531],[-.5566,.1638,.1531],[-.5624,.1638,.1531],[-.5682,.1638,.1531],[-.574,.1638,.1531],[-.5799,.1638,.1531],[-.5857,.1665,.1531],[-.5915,.1665,.1531],[-.5973,.1665,.1531],[-.6031,.1665,.1531],[-.6089,.1665,.1531],[-.6147,.1692,.1531],[-.6205,.1692,.1531],[-.6263,.1692,.1531],[-.6321,.1692,.1531],[-.6379,.1692,.1531],[-.6437,.1692,.1531],[-.6495,.1692,.1531],[-.6554,.1692,.1531],[-.6612,.1718,.1531],[-.667,.1718,.1531],[-.6728,.1718,.1531],[-.6786,.1718,.1531],[-.6844,.1718,.1531],[-.6902,.1718,.1531],[-.696,.1745,.1531],[-.7018,.1745,.1531],[-.7076,.1745,.1531],[-.7134,.1745,.1531],[-.7192,.1745,.1531],[-.725,.1745,.1531],[-.7309,.1745,.1531],[-.7367,.1772,.1531],[-.7425,.1772,.1531],[-.7483,.1772,.1531],[-.7541,.1772,.1531],[-.7599,.1772,.1531],[-.7657,.1772,.1531],[-.7715,.1772,.1531],[-.7773,.1799,.1531],[-.7831,.1799,.1531],[-.7889,.1799,.1531],[-.7947,.1799,.1531],[-.8005,.1799,.1531],[-.8064,.1799,.1531],[-.8122,.1799,.1531],[-.818,.1826,.1531],[-.8238,.1826,.1531],[-.8296,.1826,.1531],[-.8354,.1826,.1531],[-.8412,.1826,.1531],[-.847,.1826,.1531],[-.8528,.1853,.1531],[-.8586,.1853,.1531],[-.8644,.1853,.1531],[-.8702,.1853,.1531],[-.876,.1853,.1531],[-.8819,.1853,.1531],[-.8877,.1853,.1531],[-.8935,.1853,.1531],[-.8993,.1879,.1531],[-.9051,.1879,.1531],[-.9109,.1879,.1531],[-.9167,.1879,.1531],[-.9225,.1879,.1531],[-.9283,.1906,.1531],[-.9341,.1906,.1531],[-.9399,.1906,.1531],[-.9457,.1906,.1531],[-.9515,.1906,.1531],[-.9574,.1933,.1531],[-.9632,.1933,.1531],[-.969,.1933,.1531],[-.9748,.1933,.1531],[-.9806,.1933,.1531],[-.9864,.1933,.1531],[-.9922,.196,.1531],[-.998,.196,.1531],[-1.0038,.196,.1531],[-1.0096,.196,.1531],[-1.0154,.196,.1531],[-1.0212,.196,.1531],[-1.027,.196,.1531],[-1.0329,.1987,.1531],[-1.0387,.1987,.1531],[-1.0445,.1987,.1531],[-1.0503,.1987,.1531],[-1.0561,.2014,.1531],[-1.0619,.2014,.1531],[-1.0677,.2014,.1531],[-1.0735,.2014,.1531],[-1.0793,.2014,.1531],[-1.0851,.1906,.1531],[-1.0909,.1853,.1531],[-1.0967,.1772,.1531],[-1.1025,.1692,.1531],[-1.1084,.1665,.1531],[-1.1142,.1665,.1531]]}],finsAround:4,finsFrom:null,engines:{ring:8,centre:!0,f:.34,colour:[60,58,55],profile:[[-1.1103,.1645],[-1.1142,.1645],[-1.118,.1645],[-1.1219,.1644],[-1.1258,.1671],[-1.1297,.167],[-1.1335,.167],[-1.1374,.167],[-1.1413,.1643],[-1.1451,.1563],[-1.149,.151],[-1.1529,.151],[-1.1568,.1457],[-1.1606,.1456],[-1.1645,.1483],[-1.1684,.1509],[-1.1722,.1535],[-1.1761,.1535],[-1.18,.1561],[-1.1839,.1587],[-1.1877,.1587],[-1.1916,.1613],[-1.1955,.1639],[-1.1993,.1639],[-1.2032,.1665],[-1.2071,.1692],[-1.211,.1691],[-1.2148,.1717],[-1.2187,.1744],[-1.2226,.169],[-1.2264,.1585],[-1.2303,.132],[-1.2342,.0924]]}}],badge:{y:.9137,d:.251,r:.1673},band:[.7551,.774],head:{top:1.6,cut:1.0723,mean:.7752,r:.2062}},newGlenn:{id:"new-glenn",shape:"newGlenn",atlas:{w:897,h:1142,cap:[.9933,.9947,.9978,.9982]},parts:[{name:"core",uv:[0,.1033,.8562,1],top:1.6,end:-1.1485,profile:[[1.6,.0169],[1.5886,.0402],[1.5771,.0587],[1.5657,.0741],[1.5543,.0879],[1.5428,.1001],[1.5314,.1112],[1.5199,.1216],[1.5085,.1311],[1.4971,.1398],[1.4856,.1476],[1.4742,.1546],[1.4628,.1608],[1.4513,.1666],[1.4399,.1717],[1.4285,.1762],[1.417,.1798],[1.4056,.1828],[1.3941,.1851],[1.3827,.1868],[1.3713,.1879],[1.3598,.1885],[1.3484,.1888],[1.337,.1889],[1.3255,.1888],[1.3141,.1887],[1.3027,.1885],[1.2912,.1883],[1.2798,.1881],[1.2683,.1879],[1.2569,.1878],[1.2455,.1876],[1.234,.1874],[1.2226,.1873],[1.2112,.1871],[1.1997,.187],[1.1883,.1871],[1.1769,.1873],[1.1654,.1876],[1.154,.1877],[1.1426,.1876],[1.1311,.1875],[1.1197,.1873],[1.1082,.1871],[1.0968,.1871],[1.0854,.1875],[1.0739,.1881],[1.0625,.1882],[1.0511,.1874],[1.0396,.1865],[1.0282,.186],[1.0168,.1858],[1.0053,.1856],[.9939,.1854],[.9824,.1852],[.971,.1851],[.9596,.1849],[.9481,.1848],[.9367,.1846],[.9253,.1845],[.9138,.1845],[.9024,.1848],[.891,.1851],[.8795,.1852],[.8681,.1852],[.8566,.1852],[.8452,.1855],[.8338,.1858],[.8223,.1859],[.8109,.1858],[.7995,.1856],[.788,.1855],[.7766,.1853],[.7652,.1852],[.7537,.1853],[.7423,.1856],[.7308,.1859],[.7194,.1859],[.708,.1858],[.6965,.1856],[.6851,.1854],[.6737,.1852],[.6622,.1854],[.6508,.1862],[.6394,.1869],[.6279,.1869],[.6165,.1864],[.605,.1862],[.5936,.1866],[.5822,.1873],[.5707,.1879],[.5593,.1881],[.5479,.188],[.5364,.1878],[.525,.1877],[.5136,.1875],[.5021,.1873],[.4907,.1872],[.4792,.1871],[.4678,.187],[.4564,.1869],[.4449,.1869],[.4335,.1869],[.4221,.1869],[.4106,.187],[.3992,.1872],[.3878,.1873],[.3763,.1876],[.3649,.1879],[.3534,.1883],[.342,.1888],[.3306,.1894],[.3191,.19],[.3077,.1902],[.2963,.1902],[.2848,.1901],[.2734,.19],[.262,.1898],[.2505,.1896],[.2391,.1895],[.2277,.1893],[.2162,.1891],[.2048,.189],[.1933,.1888],[.1819,.1887],[.1705,.1885],[.159,.1883],[.1476,.1883],[.1362,.1883],[.1247,.1887],[.1133,.1893],[.1019,.1898],[.0904,.19],[.079,.19],[.0675,.1899],[.0561,.1898],[.0447,.1896],[.0332,.1894],[.0218,.1893],[.0104,.1891],[-.0011,.189],[-.0125,.1888],[-.0239,.1887],[-.0354,.1885],[-.0468,.1884],[-.0583,.1885],[-.0697,.1888],[-.0811,.1891],[-.0926,.1891],[-.104,.1891],[-.1154,.1893],[-.1269,.1896],[-.1383,.1898],[-.1497,.1897],[-.1612,.1896],[-.1726,.1894],[-.1841,.1893],[-.1955,.1891],[-.2069,.189],[-.2184,.1889],[-.2298,.189],[-.2412,.1898],[-.2527,.192],[-.2641,.1961],[-.2755,.2008],[-.287,.2041],[-.2984,.2054],[-.3099,.2056],[-.3213,.2055],[-.3327,.2053],[-.3442,.2051],[-.3556,.205],[-.367,.2048],[-.3785,.2046],[-.3899,.2045],[-.4013,.2043],[-.4128,.2042],[-.4242,.204],[-.4357,.2038],[-.4471,.2036],[-.4585,.2035],[-.47,.2033],[-.4814,.2032],[-.4928,.203],[-.5043,.2028],[-.5157,.2027],[-.5271,.2025],[-.5386,.2023],[-.55,.2022],[-.5614,.202],[-.5729,.2018],[-.5843,.2017],[-.5958,.2015],[-.6072,.2014],[-.6186,.2012],[-.6301,.2011],[-.6415,.2009],[-.6529,.2007],[-.6644,.2006],[-.6758,.2004],[-.6872,.2003],[-.6987,.2001],[-.7101,.1999],[-.7216,.1998],[-.733,.1996],[-.7444,.1995],[-.7559,.1993],[-.7673,.1991],[-.7787,.199],[-.7902,.1988],[-.8016,.1987],[-.813,.1985],[-.8245,.1984],[-.8359,.1982],[-.8474,.198],[-.8588,.1979],[-.8702,.1977],[-.8817,.1976],[-.8931,.1974],[-.9045,.1973],[-.916,.1971],[-.9274,.197],[-.9388,.1968],[-.9503,.1966],[-.9617,.1965],[-.9732,.1963],[-.9846,.1962],[-.996,.196],[-1.0075,.1959],[-1.0189,.1957],[-1.0303,.1956],[-1.0418,.1954],[-1.0532,.1953],[-1.0646,.1951],[-1.0761,.195],[-1.0875,.1948],[-1.099,.1947],[-1.1104,.1945],[-1.1218,.1944],[-1.1333,.1942],[-1.1447,.1941],[-1.1485,.194]],at:[[0,0]],fins:[{side:-1,uv:[.8562,.9002,.971,1],x0:-.3011,x1:.0015,y0:.5517,y1:.3344,outline:[[.5517,.1865,.1865],[.546,.2012,.1865],[.5402,.2159,.1865],[.5345,.2306,.1865],[.5288,.2423,.1865],[.5231,.2541,.1865],[.5174,.2688,.1865],[.5117,.2834,.1865],[.5059,.2952,.1865],[.5002,.2982,.1865],[.4945,.2982,.1865],[.4888,.2982,.1866],[.4831,.2982,.1866],[.4773,.2982,.1866],[.4716,.2982,.1866],[.4659,.2982,.1867],[.4602,.2952,.1867],[.4545,.2834,.1868],[.4488,.2746,.1869],[.443,.2629,.1869],[.4373,.2541,.187],[.4316,.2453,.1871],[.4259,.2335,.1872],[.4202,.2247,.1873],[.4144,.2247,.1874],[.4087,.2247,.1875],[.403,.2247,.1877],[.3973,.2247,.1879],[.3916,.2247,.188],[.3859,.2247,.1882],[.3801,.2247,.1884],[.3744,.2247,.1886],[.3687,.2218,.1889],[.363,.213,.1891],[.3573,.2042,.1894],[.3515,.1953,.1897],[.3458,.1924,.19],[.3401,.1894,.1904],[.3363,.1894,.1906]]},{side:1,uv:[.8562,.7986,.9721,.8984],x0:-.0015,x1:.304,y0:.5517,y1:.3344,outline:[[.5517,.1865,.1865],[.546,.1953,.1865],[.5402,.2042,.1865],[.5345,.213,.1865],[.5288,.2247,.1865],[.5231,.2365,.1865],[.5174,.2482,.1865],[.5117,.26,.1865],[.5059,.2717,.1865],[.5002,.2805,.1865],[.4945,.2893,.1865],[.4888,.2982,.1866],[.4831,.3011,.1866],[.4773,.3011,.1866],[.4716,.3011,.1866],[.4659,.3011,.1867],[.4602,.3011,.1867],[.4545,.3011,.1868],[.4488,.3011,.1869],[.443,.2952,.1869],[.4373,.2834,.187],[.4316,.2746,.1871],[.4259,.2658,.1872],[.4202,.257,.1873],[.4144,.2453,.1874],[.4087,.2335,.1875],[.403,.2247,.1877],[.3973,.2218,.1879],[.3916,.2218,.188],[.3859,.2218,.1882],[.3801,.2247,.1884],[.3744,.2247,.1886],[.3687,.2247,.1889],[.363,.2247,.1891],[.3573,.2218,.1894],[.3515,.2159,.1897],[.3458,.2071,.19],[.3401,.1983,.1904],[.3363,.1924,.1906]]},{side:-1,uv:[.8562,.4002,.9911,.7968],x0:-.3253,x1:.0013,y0:-.2908,y1:-1.1542,outline:[[-.2908,.2038,.1986],[-.2965,.2065,.1992],[-.3022,.2092,.1995],[-.3079,.2146,.1997],[-.3137,.2146,.1997],[-.3194,.2173,.1998],[-.3251,.22,.1998],[-.3308,.2227,.1998],[-.3365,.2254,.1998],[-.3423,.2281,.1998],[-.348,.2308,.1998],[-.3537,.2335,.1998],[-.3594,.2389,.1998],[-.3651,.2416,.1998],[-.3708,.2443,.1998],[-.3766,.247,.1998],[-.3823,.2497,.1998],[-.388,.2524,.1998],[-.3937,.2551,.1998],[-.3994,.2578,.1998],[-.4052,.2605,.1998],[-.4109,.2632,.1998],[-.4166,.2659,.1998],[-.4223,.2686,.1998],[-.428,.2713,.1998],[-.4337,.274,.1998],[-.4395,.2767,.1998],[-.4452,.2794,.1998],[-.4509,.2821,.1998],[-.4566,.2848,.1998],[-.4623,.2875,.1998],[-.4681,.2902,.1998],[-.4738,.2929,.1998],[-.4795,.2956,.1998],[-.4852,.2983,.1998],[-.4909,.301,.1998],[-.4966,.3037,.1998],[-.5024,.3037,.1998],[-.5081,.3064,.1998],[-.5138,.3091,.1998],[-.5195,.3091,.1998],[-.5252,.3118,.1998],[-.531,.3118,.1998],[-.5367,.3145,.1998],[-.5424,.3145,.1998],[-.5481,.3145,.1998],[-.5538,.3145,.1998],[-.5595,.3145,.1998],[-.5653,.3172,.1998],[-.571,.3172,.1998],[-.5767,.3172,.1998],[-.5824,.3172,.1998],[-.5881,.3172,.1998],[-.5939,.3172,.1998],[-.5996,.3172,.1998],[-.6053,.3172,.1998],[-.611,.3172,.1998],[-.6167,.3172,.1998],[-.6224,.3199,.1998],[-.6282,.3199,.1998],[-.6339,.3199,.1998],[-.6396,.3199,.1998],[-.6453,.3199,.1998],[-.651,.3199,.1998],[-.6568,.3199,.1998],[-.6625,.3199,.1998],[-.6682,.3199,.1998],[-.6739,.3199,.1998],[-.6796,.3199,.1998],[-.6853,.3226,.1998],[-.6911,.3226,.1998],[-.6968,.3226,.1998],[-.7025,.3226,.1998],[-.7082,.3226,.1998],[-.7139,.3226,.1998],[-.7197,.3226,.1998],[-.7254,.3226,.1998],[-.7311,.3199,.1998],[-.7368,.3199,.1998],[-.7425,.3199,.1998],[-.7482,.3199,.1998],[-.754,.3199,.1998],[-.7597,.3172,.1998],[-.7654,.3172,.1998],[-.7711,.3172,.1998],[-.7768,.3172,.1998],[-.7826,.3172,.1998],[-.7883,.3145,.1998],[-.794,.3145,.1998],[-.7997,.3145,.1998],[-.8054,.3145,.1998],[-.8111,.3145,.1998],[-.8169,.3118,.1998],[-.8226,.3118,.1998],[-.8283,.3118,.1998],[-.834,.3118,.1998],[-.8397,.3091,.1998],[-.8454,.3091,.1998],[-.8512,.3091,.1998],[-.8569,.3091,.1998],[-.8626,.3091,.1998],[-.8683,.3091,.1998],[-.874,.3064,.1998],[-.8798,.3064,.1998],[-.8855,.3064,.1998],[-.8912,.3064,.1998],[-.8969,.3064,.1998],[-.9026,.3064,.1998],[-.9083,.3037,.1998],[-.9141,.3037,.1998],[-.9198,.3037,.1998],[-.9255,.3037,.1998],[-.9312,.3037,.1998],[-.9369,.3037,.1998],[-.9427,.3037,.1998],[-.9484,.301,.1998],[-.9541,.301,.1998],[-.9598,.301,.1998],[-.9655,.301,.1998],[-.9712,.301,.1998],[-.977,.2983,.1998],[-.9827,.2983,.1998],[-.9884,.2983,.1998],[-.9941,.2983,.1998],[-.9998,.2983,.1998],[-1.0056,.2956,.1998],[-1.0113,.2956,.1998],[-1.017,.2929,.1998],[-1.0227,.2902,.1998],[-1.0284,.2875,.1998],[-1.0341,.2848,.1998],[-1.0399,.2848,.1998],[-1.0456,.2848,.1998],[-1.0513,.2848,.1998],[-1.057,.2848,.1998],[-1.0627,.2848,.1998],[-1.0685,.2848,.1998],[-1.0742,.2848,.1998],[-1.0799,.2848,.1998],[-1.0856,.2848,.1998],[-1.0913,.2848,.1998],[-1.097,.2848,.1998],[-1.1028,.2848,.1998],[-1.1085,.2848,.1998],[-1.1142,.2848,.1998],[-1.1199,.2848,.1998],[-1.1256,.2848,.1998],[-1.1314,.2821,.1998],[-1.1371,.2821,.1998],[-1.1428,.2794,.1998],[-1.1485,.274,.1998],[-1.1523,.2686,.1998]]},{side:1,uv:[.8562,.0018,.99,.3984],x0:-.0013,x1:.3226,y0:-.2908,y1:-1.1542,outline:[[-.2908,.2038,.1986],[-.2965,.2065,.1992],[-.3022,.2092,.1995],[-.3079,.2119,.1997],[-.3137,.2146,.1997],[-.3194,.2173,.1998],[-.3251,.22,.1998],[-.3308,.2227,.1998],[-.3365,.2281,.1998],[-.3423,.2308,.1998],[-.348,.2335,.1998],[-.3537,.2362,.1998],[-.3594,.2389,.1998],[-.3651,.2416,.1998],[-.3708,.2443,.1998],[-.3766,.247,.1998],[-.3823,.2497,.1998],[-.388,.2524,.1998],[-.3937,.2551,.1998],[-.3994,.2578,.1998],[-.4052,.2605,.1998],[-.4109,.2632,.1998],[-.4166,.2659,.1998],[-.4223,.2686,.1998],[-.428,.2713,.1998],[-.4337,.274,.1998],[-.4395,.2767,.1998],[-.4452,.2794,.1998],[-.4509,.2821,.1998],[-.4566,.2848,.1998],[-.4623,.2875,.1998],[-.4681,.2902,.1998],[-.4738,.2929,.1998],[-.4795,.2956,.1998],[-.4852,.2983,.1998],[-.4909,.301,.1998],[-.4966,.3037,.1998],[-.5024,.3037,.1998],[-.5081,.3064,.1998],[-.5138,.3091,.1998],[-.5195,.3091,.1998],[-.5252,.3118,.1998],[-.531,.3118,.1998],[-.5367,.3118,.1998],[-.5424,.3145,.1998],[-.5481,.3145,.1998],[-.5538,.3145,.1998],[-.5595,.3145,.1998],[-.5653,.3145,.1998],[-.571,.3145,.1998],[-.5767,.3145,.1998],[-.5824,.3172,.1998],[-.5881,.3172,.1998],[-.5939,.3172,.1998],[-.5996,.3172,.1998],[-.6053,.3172,.1998],[-.611,.3172,.1998],[-.6167,.3172,.1998],[-.6224,.3172,.1998],[-.6282,.3172,.1998],[-.6339,.3172,.1998],[-.6396,.3172,.1998],[-.6453,.3172,.1998],[-.651,.3172,.1998],[-.6568,.3199,.1998],[-.6625,.3199,.1998],[-.6682,.3199,.1998],[-.6739,.3199,.1998],[-.6796,.3199,.1998],[-.6853,.3199,.1998],[-.6911,.3199,.1998],[-.6968,.3199,.1998],[-.7025,.3199,.1998],[-.7082,.3199,.1998],[-.7139,.3199,.1998],[-.7197,.3199,.1998],[-.7254,.3199,.1998],[-.7311,.3199,.1998],[-.7368,.3199,.1998],[-.7425,.3199,.1998],[-.7482,.3199,.1998],[-.754,.3172,.1998],[-.7597,.3172,.1998],[-.7654,.3172,.1998],[-.7711,.3172,.1998],[-.7768,.3172,.1998],[-.7826,.3145,.1998],[-.7883,.3145,.1998],[-.794,.3145,.1998],[-.7997,.3145,.1998],[-.8054,.3118,.1998],[-.8111,.3118,.1998],[-.8169,.3118,.1998],[-.8226,.3118,.1998],[-.8283,.3118,.1998],[-.834,.3091,.1998],[-.8397,.3091,.1998],[-.8454,.3091,.1998],[-.8512,.3091,.1998],[-.8569,.3064,.1998],[-.8626,.3064,.1998],[-.8683,.3064,.1998],[-.874,.3064,.1998],[-.8798,.3064,.1998],[-.8855,.3037,.1998],[-.8912,.3037,.1998],[-.8969,.3037,.1998],[-.9026,.3037,.1998],[-.9083,.3037,.1998],[-.9141,.3037,.1998],[-.9198,.3037,.1998],[-.9255,.301,.1998],[-.9312,.301,.1998],[-.9369,.301,.1998],[-.9427,.301,.1998],[-.9484,.301,.1998],[-.9541,.301,.1998],[-.9598,.2983,.1998],[-.9655,.2983,.1998],[-.9712,.2983,.1998],[-.977,.2983,.1998],[-.9827,.2983,.1998],[-.9884,.2983,.1998],[-.9941,.2956,.1998],[-.9998,.2956,.1998],[-1.0056,.2956,.1998],[-1.0113,.2929,.1998],[-1.017,.2902,.1998],[-1.0227,.2875,.1998],[-1.0284,.2875,.1998],[-1.0341,.2848,.1998],[-1.0399,.2848,.1998],[-1.0456,.2848,.1998],[-1.0513,.2848,.1998],[-1.057,.2848,.1998],[-1.0627,.2848,.1998],[-1.0685,.2848,.1998],[-1.0742,.2848,.1998],[-1.0799,.2848,.1998],[-1.0856,.2848,.1998],[-1.0913,.2848,.1998],[-1.097,.2848,.1998],[-1.1028,.2848,.1998],[-1.1085,.2848,.1998],[-1.1142,.2848,.1998],[-1.1199,.2848,.1998],[-1.1256,.2848,.1998],[-1.1314,.2821,.1998],[-1.1371,.2821,.1998],[-1.1428,.2794,.1998],[-1.1485,.2713,.1998],[-1.1523,.2659,.1998]]}],finsAround:2,finsFrom:null,engines:{ring:6,centre:!0,f:.3,colour:[80,79,78],profile:[[-1.1485,.2648],[-1.1523,.2595],[-1.1561,.2516],[-1.1599,.2463],[-1.1638,.241],[-1.1676,.2461],[-1.1714,.2487],[-1.1752,.2512],[-1.179,.2538],[-1.1828,.255],[-1.1866,.2576],[-1.1904,.2601],[-1.1943,.2614],[-1.1981,.2639],[-1.2019,.2652],[-1.2057,.2664],[-1.2095,.2689],[-1.2133,.2702],[-1.2171,.2714],[-1.2209,.2687],[-1.2248,.2543],[-1.2286,.1734],[-1.2324,.1773],[-1.2362,.1759],[-1.24,.1576]]}}],badge:{y:.9137,d:.2768,r:.1845},band:[.7422,.7611],head:{top:1.6,cut:1.0852,mean:.6111,r:.2159}},vulcan:{id:"vulcan",shape:"vulcan",atlas:{w:1160,h:1024,cap:[.9948,.9941,.9983,.998]},parts:[{name:"core",uv:[0,0,.6621,1],top:1.6,end:-1.0752,profile:[[1.6,.0147],[1.5884,.0337],[1.5767,.0482],[1.5651,.0614],[1.5535,.0738],[1.5418,.0854],[1.5302,.0963],[1.5186,.1066],[1.5069,.1166],[1.4953,.1261],[1.4837,.1351],[1.4721,.1436],[1.4604,.1518],[1.4488,.1595],[1.4372,.1668],[1.4255,.1735],[1.4139,.1798],[1.4023,.1856],[1.3906,.1911],[1.379,.1963],[1.3674,.2012],[1.3557,.2057],[1.3441,.2099],[1.3325,.2137],[1.3208,.2171],[1.3092,.2202],[1.2976,.2228],[1.286,.2252],[1.2743,.2273],[1.2627,.229],[1.2511,.2305],[1.2394,.2316],[1.2278,.2323],[1.2162,.2327],[1.2045,.2328],[1.1929,.2326],[1.1813,.2325],[1.1696,.2326],[1.158,.2325],[1.1464,.2325],[1.1347,.2326],[1.1231,.2327],[1.1115,.2326],[1.0998,.2322],[1.0882,.2317],[1.0766,.2315],[1.065,.2314],[1.0533,.2311],[1.0417,.2307],[1.0301,.2306],[1.0184,.2308],[1.0068,.2311],[.9952,.2312],[.9835,.2311],[.9719,.2309],[.9603,.2307],[.9486,.2304],[.937,.2298],[.9254,.2292],[.9137,.2289],[.9021,.2287],[.8905,.2287],[.8789,.2288],[.8672,.229],[.8556,.2289],[.844,.2285],[.8323,.2282],[.8207,.2279],[.8091,.2279],[.7974,.228],[.7858,.2278],[.7742,.2273],[.7625,.227],[.7509,.2266],[.7393,.2254],[.7276,.2226],[.716,.2181],[.7044,.2128],[.6928,.2072],[.6811,.2015],[.6695,.196],[.6579,.1907],[.6462,.1855],[.6346,.1806],[.623,.1765],[.6113,.1743],[.5997,.1747],[.5881,.1766],[.5764,.1791],[.5648,.1818],[.5532,.1846],[.5415,.1876],[.5299,.1906],[.5183,.1938],[.5066,.1969],[.495,.2],[.4834,.2031],[.4718,.2062],[.4601,.2088],[.4485,.2104],[.4369,.2108],[.4252,.2104],[.4136,.2102],[.402,.2102],[.3903,.2101],[.3787,.21],[.3671,.2099],[.3554,.2098],[.3438,.2097],[.3322,.2095],[.3205,.2094],[.3089,.2093],[.2973,.2093],[.2857,.2094],[.274,.2094],[.2624,.2091],[.2508,.2088],[.2391,.2086],[.2275,.2084],[.2159,.2083],[.2042,.2082],[.1926,.208],[.181,.2079],[.1693,.2078],[.1577,.2077],[.1461,.2075],[.1344,.2074],[.1228,.2073],[.1112,.2072],[.0995,.2071],[.0879,.2069],[.0763,.2068],[.0647,.2067],[.053,.2066],[.0414,.2065],[.0298,.2063],[.0181,.2062],[.0065,.2061],[-.0051,.206],[-.0168,.2059],[-.0284,.2057],[-.04,.2056],[-.0517,.2055],[-.0633,.2054],[-.0749,.2052],[-.0866,.2051],[-.0982,.205],[-.1098,.2049],[-.1214,.2048],[-.1331,.2046],[-.1447,.2045],[-.1563,.2044],[-.168,.2043],[-.1796,.2042],[-.1912,.2041],[-.2029,.2039],[-.2145,.2038],[-.2261,.2037],[-.2378,.2036],[-.2494,.2035],[-.261,.2033],[-.2727,.2032],[-.2843,.2031],[-.2959,.203],[-.3075,.2029],[-.3192,.2028],[-.3308,.2026],[-.3424,.2025],[-.3541,.2024],[-.3657,.2023],[-.3773,.2022],[-.389,.202],[-.4006,.2019],[-.4122,.2018],[-.4239,.2017],[-.4355,.2016],[-.4471,.2015],[-.4588,.2013],[-.4704,.2012],[-.482,.2011],[-.4937,.201],[-.5053,.2009],[-.5169,.2008],[-.5285,.2007],[-.5402,.2005],[-.5518,.2004],[-.5634,.2003],[-.5751,.2002],[-.5867,.2001],[-.5983,.2],[-.61,.1999],[-.6216,.1997],[-.6332,.1996],[-.6449,.1995],[-.6565,.1994],[-.6681,.1993],[-.6798,.1992],[-.6914,.1991],[-.703,.199],[-.7146,.1988],[-.7263,.1987],[-.7379,.1986],[-.7495,.1985],[-.7612,.1984],[-.7728,.1983],[-.7844,.1982],[-.7961,.1981],[-.8077,.1979],[-.8193,.1978],[-.831,.1977],[-.8426,.1976],[-.8542,.1975],[-.8659,.1974],[-.8775,.1973],[-.8891,.1972],[-.9008,.1971],[-.9124,.1969],[-.924,.1968],[-.9356,.1967],[-.9473,.1966],[-.9589,.1965],[-.9705,.1964],[-.9822,.1963],[-.9938,.1962],[-1.0054,.1961],[-1.0171,.196],[-1.0287,.1958],[-1.0403,.1957],[-1.052,.1956],[-1.0636,.1955],[-1.0752,.1954]],at:[[0,0]],fins:[],finsAround:0,finsFrom:null,engines:{ring:2,centre:!1,f:.5,colour:[62,59,55],profile:[[-1.0752,.1556],[-1.0791,.1542],[-1.083,.1516],[-1.0869,.149],[-1.0907,.1464],[-1.0946,.1464],[-1.0985,.1464],[-1.1024,.1489],[-1.1062,.1489],[-1.1101,.1514],[-1.114,.1527],[-1.1179,.154],[-1.1217,.1565],[-1.1256,.159],[-1.1295,.159],[-1.1334,.1615],[-1.1373,.1628],[-1.1411,.164],[-1.145,.1653],[-1.1489,.1665],[-1.1528,.1691],[-1.1566,.169],[-1.1605,.1716],[-1.1644,.1715],[-1.1683,.1728],[-1.1722,.174],[-1.176,.1753],[-1.1799,.1765],[-1.1838,.1778],[-1.1877,.179],[-1.1915,.1803],[-1.1954,.1802],[-1.1993,.1827],[-1.2032,.1827],[-1.207,.184],[-1.2109,.1852],[-1.2148,.1852],[-1.2187,.1864],[-1.2226,.1864],[-1.2264,.1863],[-1.2303,.1812],[-1.2342,.1684],[-1.2381,.1416]]}},{name:"booster",uv:[.6621,.3447,.9931,1],top:.2159,end:-1.083,profile:[[.2159,.0039],[.2042,.011],[.1926,.0173],[.181,.0238],[.1693,.0299],[.1577,.0355],[.1461,.041],[.1344,.0465],[.1228,.0521],[.1112,.0579],[.0995,.0635],[.0879,.069],[.0763,.0741],[.0647,.0782],[.053,.0806],[.0414,.0813],[.0298,.0814],[.0181,.0815],[.0065,.0818],[-.0051,.0826],[-.0168,.0834],[-.0284,.0838],[-.04,.0839],[-.0517,.0838],[-.0633,.0838],[-.0749,.0837],[-.0866,.0837],[-.0982,.0838],[-.1098,.0839],[-.1214,.0837],[-.1331,.0835],[-.1447,.0834],[-.1563,.0834],[-.168,.0833],[-.1796,.0833],[-.1912,.0832],[-.2029,.0832],[-.2145,.0831],[-.2261,.0831],[-.2378,.0831],[-.2494,.083],[-.261,.0829],[-.2727,.0829],[-.2843,.0829],[-.2959,.0828],[-.3075,.0828],[-.3192,.0829],[-.3308,.083],[-.3424,.0828],[-.3541,.0826],[-.3657,.0825],[-.3773,.0825],[-.389,.0824],[-.4006,.0824],[-.4122,.0823],[-.4239,.0823],[-.4355,.0822],[-.4471,.0822],[-.4588,.0821],[-.4704,.0821],[-.482,.0821],[-.4937,.0821],[-.5053,.0821],[-.5169,.0822],[-.5285,.0821],[-.5402,.0819],[-.5518,.0818],[-.5634,.0817],[-.5751,.0817],[-.5867,.0816],[-.5983,.0816],[-.61,.0815],[-.6216,.0815],[-.6332,.0814],[-.6449,.0814],[-.6565,.0813],[-.6681,.0813],[-.6798,.0813],[-.6914,.0813],[-.703,.0813],[-.7146,.0812],[-.7263,.0811],[-.7379,.081],[-.7495,.081],[-.7612,.0809],[-.7728,.0809],[-.7844,.0808],[-.7961,.0808],[-.8077,.0807],[-.8193,.0807],[-.831,.0806],[-.8426,.0806],[-.8542,.0806],[-.8659,.0806],[-.8775,.0807],[-.8891,.0808],[-.9008,.0808],[-.9124,.0805],[-.924,.0803],[-.9356,.0803],[-.9473,.0802],[-.9589,.0801],[-.9705,.0801],[-.9822,.0801],[-.9938,.08],[-1.0054,.08],[-1.0171,.0799],[-1.0287,.0798],[-1.0403,.0792],[-1.052,.0775],[-1.0636,.0749],[-1.0752,.0726],[-1.083,.0715]],at:[[-1.5708,.3099],[1.5708,.3099]],fins:[],finsAround:0,finsFrom:null,engines:{ring:0,centre:!0,f:1,colour:[88,83,79],profile:[[-1.083,.0694],[-1.0869,.0668],[-1.0907,.0668],[-1.0946,.0668],[-1.0985,.0642],[-1.1024,.0642],[-1.1062,.0616],[-1.1101,.0539],[-1.114,.0462],[-1.1179,.0462],[-1.1217,.0462],[-1.1256,.0487],[-1.1295,.0487],[-1.1334,.0513],[-1.1373,.0513],[-1.1411,.0538],[-1.145,.0538],[-1.1489,.0564],[-1.1528,.0564],[-1.1566,.0589],[-1.1605,.0589],[-1.1644,.0614],[-1.1683,.0614],[-1.1722,.064],[-1.176,.064],[-1.1799,.0665],[-1.1838,.0665],[-1.1877,.069],[-1.1915,.069],[-1.1954,.0716],[-1.1993,.0716],[-1.2032,.0741],[-1.207,.0741],[-1.2109,.0664],[-1.2148,.0281]]}}],badge:{y:.9137,d:.3434,r:.2289},band:[.7089,.7278],head:{top:1.6,cut:1.1185,mean:.8006,r:.2444}},cz2f:{id:"long-march-2f",shape:"cz2f",atlas:{w:1160,h:1024,cap:[.9948,.9941,.9983,.998]},parts:[{name:"core",uv:[0,0,.6621,1],top:1.5981,end:-1.1021,profile:[[1.5981,.0102],[1.5864,.0199],[1.5747,.0267],[1.5631,.031],[1.5514,.0329],[1.5398,.0333],[1.5281,.0336],[1.5165,.0345],[1.5048,.0363],[1.4932,.0387],[1.4815,.0404],[1.4698,.0395],[1.4582,.0379],[1.4465,.0378],[1.4349,.0389],[1.4232,.0405],[1.4116,.0435],[1.3999,.0497],[1.3883,.0568],[1.3766,.0581],[1.365,.0526],[1.3533,.047],[1.3416,.0455],[1.33,.0466],[1.3183,.0486],[1.3067,.0508],[1.295,.0533],[1.2834,.0559],[1.2717,.0587],[1.2601,.0614],[1.2484,.064],[1.2367,.0668],[1.2251,.07],[1.2134,.074],[1.2018,.0791],[1.1901,.084],[1.1785,.0891],[1.1668,.0963],[1.1552,.1056],[1.1435,.1157],[1.1318,.1259],[1.1202,.1358],[1.1085,.1455],[1.0969,.1551],[1.0852,.1644],[1.0736,.1734],[1.0619,.1818],[1.0503,.1889],[1.0386,.1945],[1.0269,.1982],[1.0153,.1999],[1.0036,.2004],[.992,.2006],[.9803,.201],[.9687,.2016],[.957,.202],[.9454,.202],[.9337,.202],[.9221,.2021],[.9104,.2028],[.8987,.2042],[.8871,.2056],[.8754,.2056],[.8638,.2041],[.8521,.2024],[.8405,.2015],[.8288,.2012],[.8172,.2011],[.8055,.2012],[.7938,.2016],[.7822,.2024],[.7705,.2026],[.7589,.2016],[.7472,.1997],[.7356,.1962],[.7239,.1908],[.7123,.1844],[.7006,.1786],[.6889,.175],[.6773,.1736],[.6656,.1731],[.654,.1728],[.6423,.1731],[.6307,.1738],[.619,.1735],[.6074,.1717],[.5957,.1696],[.584,.1682],[.5724,.1675],[.5607,.1676],[.5491,.1681],[.5374,.1686],[.5258,.1688],[.5141,.1687],[.5025,.1686],[.4908,.1686],[.4792,.1687],[.4675,.1694],[.4558,.1707],[.4442,.172],[.4325,.1724],[.4209,.1718],[.4092,.1709],[.3976,.1703],[.3859,.1701],[.3743,.1704],[.3626,.171],[.3509,.1715],[.3393,.1716],[.3276,.1716],[.316,.1715],[.3043,.1716],[.2927,.1722],[.281,.1732],[.2694,.174],[.2577,.1738],[.246,.1733],[.2344,.173],[.2227,.1731],[.2111,.1736],[.1994,.174],[.1878,.1737],[.1761,.1728],[.1645,.1719],[.1528,.1716],[.1411,.1719],[.1295,.1721],[.1178,.172],[.1062,.1715],[.0945,.1712],[.0829,.1713],[.0712,.1713],[.0596,.1713],[.0479,.1715],[.0363,.1717],[.0246,.1717],[.0129,.1716],[.0013,.1716],[-.0104,.1717],[-.022,.1719],[-.0337,.1721],[-.0453,.1718],[-.057,.1714],[-.0686,.1711],[-.0803,.1711],[-.092,.171],[-.1036,.1709],[-.1153,.1708],[-.1269,.1707],[-.1386,.1707],[-.1502,.1706],[-.1619,.1705],[-.1735,.1705],[-.1852,.1704],[-.1969,.1703],[-.2085,.1703],[-.2202,.1702],[-.2318,.1701],[-.2435,.1701],[-.2551,.17],[-.2668,.1699],[-.2784,.1698],[-.2901,.1698],[-.3018,.1697],[-.3134,.1696],[-.3251,.1696],[-.3367,.1695],[-.3484,.1694],[-.36,.1694],[-.3717,.1693],[-.3833,.1692],[-.395,.1692],[-.4066,.1691],[-.4183,.169],[-.43,.1689],[-.4416,.1689],[-.4533,.1688],[-.4649,.1687],[-.4766,.1687],[-.4882,.1686],[-.4999,.1685],[-.5115,.1684],[-.5232,.1684],[-.5349,.1683],[-.5465,.1682],[-.5582,.1682],[-.5698,.1681],[-.5815,.168],[-.5931,.168],[-.6048,.1679],[-.6164,.1678],[-.6281,.1678],[-.6398,.1677],[-.6514,.1677],[-.6631,.1676],[-.6747,.1675],[-.6864,.1674],[-.698,.1674],[-.7097,.1673],[-.7213,.1672],[-.733,.1671],[-.7447,.1671],[-.7563,.167],[-.768,.1669],[-.7796,.1669],[-.7913,.1668],[-.8029,.1667],[-.8146,.1667],[-.8262,.1666],[-.8379,.1665],[-.8495,.1665],[-.8612,.1664],[-.8729,.1663],[-.8845,.1663],[-.8962,.1662],[-.9078,.1661],[-.9195,.1661],[-.9311,.166],[-.9428,.1659],[-.9544,.1659],[-.9661,.1658],[-.9778,.1657],[-.9894,.1657],[-1.0011,.1656],[-1.0127,.1655],[-1.0244,.1655],[-1.036,.1654],[-1.0477,.1654],[-1.0593,.1653],[-1.071,.1652],[-1.0827,.1652],[-1.0943,.1651],[-1.1021,.165]],at:[[0,0]],fins:[],finsAround:0,finsFrom:null,engines:{ring:4,centre:!1,f:.42,colour:[76,74,72],profile:[[-1.1021,.3699],[-1.106,.3661],[-1.1098,.2617],[-1.1137,.3565],[-1.1176,.2597],[-1.1215,.2616],[-1.1254,.1516],[-1.1293,.1308],[-1.1332,.1194],[-1.137,.1213],[-1.1409,.1212],[-1.1448,.1174],[-1.1487,.1098],[-1.1526,.1041],[-1.1565,.0985],[-1.1604,.0965],[-1.1642,.089],[-1.1681,.0908],[-1.172,.0927],[-1.1759,.0965],[-1.1798,.1003],[-1.1837,.1021],[-1.1876,.104],[-1.1914,.1078],[-1.1953,.1097],[-1.1992,.1134],[-1.2031,.1153],[-1.207,.2344],[-1.2109,.1191],[-1.2147,.1228],[-1.2186,.1228],[-1.2225,.1266],[-1.2264,.1303],[-1.2303,.1265],[-1.2342,.1171],[-1.2381,.0869]]}},{name:"booster",uv:[.6621,.5381,.9931,1],top:-.1852,end:-1.1021,profile:[[-.1852,.0175],[-.1969,.044],[-.2085,.0547],[-.2202,.0633],[-.2318,.0716],[-.2435,.0795],[-.2551,.0873],[-.2668,.0951],[-.2784,.1029],[-.2901,.1109],[-.3018,.1189],[-.3134,.1266],[-.3251,.1336],[-.3367,.1393],[-.3484,.1427],[-.36,.1441],[-.3717,.1444],[-.3833,.1443],[-.395,.144],[-.4066,.1438],[-.4183,.1438],[-.43,.1437],[-.4416,.1437],[-.4533,.1436],[-.4649,.1435],[-.4766,.1435],[-.4882,.1434],[-.4999,.1434],[-.5115,.1437],[-.5232,.1444],[-.5349,.1454],[-.5465,.1462],[-.5582,.1467],[-.5698,.1468],[-.5815,.1468],[-.5931,.1467],[-.6048,.1467],[-.6164,.1466],[-.6281,.1466],[-.6398,.1465],[-.6514,.1464],[-.6631,.1464],[-.6747,.1463],[-.6864,.1463],[-.698,.1462],[-.7097,.1462],[-.7213,.1461],[-.733,.146],[-.7447,.146],[-.7563,.1462],[-.768,.1466],[-.7796,.1467],[-.7913,.1466],[-.8029,.1472],[-.8146,.1483],[-.8262,.149],[-.8379,.1493],[-.8495,.1492],[-.8612,.1492],[-.8729,.1491],[-.8845,.1491],[-.8962,.149],[-.9078,.149],[-.9195,.1489],[-.9311,.1489],[-.9428,.1489],[-.9544,.1492],[-.9661,.1502],[-.9778,.1514],[-.9894,.1521],[-1.0011,.1523],[-1.0127,.1522],[-1.0244,.1521],[-1.036,.1521],[-1.0477,.152],[-1.0593,.151],[-1.071,.1467],[-1.0827,.1367],[-1.0943,.1241],[-1.1021,.117]],at:[[.7854,.401],[2.3562,.401],[3.927,.401],[5.4978,.401]],fins:[],finsAround:0,finsFrom:null,engines:{ring:0,centre:!0,f:1,colour:[76,73,70],profile:[[-1.1021,.1024],[-1.106,.0986],[-1.1098,.0948],[-1.1137,.0834],[-1.1176,.0834],[-1.1215,.0834],[-1.1254,.091],[-1.1293,.091],[-1.1332,.0834],[-1.137,.0872],[-1.1409,.0909],[-1.1448,.0909],[-1.1487,.0947],[-1.1526,.0985],[-1.1565,.1022],[-1.1604,.1022],[-1.1642,.106],[-1.1681,.1098],[-1.172,.1098],[-1.1759,.1135],[-1.1798,.1135],[-1.1837,.1173],[-1.1876,.1173],[-1.1914,.121],[-1.1953,.1248],[-1.1992,.1248],[-1.2031,.1172],[-1.207,.0869]]}}],badge:{y:.9137,d:.3036,r:.2024},band:[.7287,.7477],head:{top:1.1835,cut:1.0702,mean:.8821,r:.2161}},cz5:{id:"long-march-5",shape:"cz5",atlas:{w:1255,h:1024,cap:[.9952,.9941,.9984,.998]},parts:[{name:"core",uv:[0,0,.612,1],top:1.6,end:-1.0981,profile:[[1.6,.0202],[1.5882,.049],[1.5763,.0688],[1.5645,.0849],[1.5527,.0991],[1.5409,.1121],[1.529,.1238],[1.5172,.1345],[1.5054,.1444],[1.4936,.1537],[1.4817,.1625],[1.4699,.1705],[1.4581,.178],[1.4463,.1849],[1.4344,.1914],[1.4226,.1974],[1.4108,.2032],[1.399,.2087],[1.3871,.2138],[1.3753,.2184],[1.3635,.2226],[1.3517,.2265],[1.3398,.2299],[1.328,.233],[1.3162,.2358],[1.3044,.2382],[1.2925,.2403],[1.2807,.2419],[1.2689,.2431],[1.2571,.2438],[1.2452,.2441],[1.2334,.2438],[1.2216,.2435],[1.2098,.2432],[1.1979,.2431],[1.1861,.2429],[1.1743,.2428],[1.1625,.2427],[1.1506,.2429],[1.1388,.2432],[1.127,.2434],[1.1152,.2434],[1.1033,.2433],[1.0915,.2431],[1.0797,.243],[1.0679,.2428],[1.056,.2427],[1.0442,.2425],[1.0324,.2424],[1.0206,.2422],[1.0087,.2421],[.9969,.242],[.9851,.2419],[.9733,.2422],[.9614,.2425],[.9496,.2429],[.9378,.2433],[.926,.2436],[.9141,.2436],[.9023,.2435],[.8905,.2434],[.8787,.2433],[.8668,.2431],[.855,.243],[.8432,.2428],[.8314,.2427],[.8195,.2426],[.8077,.2425],[.7959,.2417],[.7841,.2397],[.7722,.2367],[.7604,.2331],[.7486,.2294],[.7368,.2257],[.7249,.2223],[.7131,.2192],[.7013,.2166],[.6895,.2143],[.6776,.2123],[.6658,.2109],[.654,.2104],[.6422,.2102],[.6303,.2103],[.6185,.2105],[.6067,.2102],[.5949,.2098],[.583,.2095],[.5712,.2094],[.5594,.2092],[.5476,.2091],[.5357,.209],[.5239,.2089],[.5121,.2087],[.5003,.2086],[.4884,.2085],[.4766,.2084],[.4648,.2083],[.453,.2081],[.4411,.208],[.4293,.2079],[.4175,.2078],[.4057,.2076],[.3938,.2075],[.382,.2074],[.3702,.2073],[.3584,.2072],[.3465,.207],[.3347,.2069],[.3229,.2068],[.3111,.2067],[.2992,.2065],[.2874,.2064],[.2756,.2063],[.2638,.2062],[.2519,.2061],[.2401,.2059],[.2283,.2058],[.2165,.2057],[.2046,.2056],[.1928,.2054],[.181,.2053],[.1692,.2052],[.1573,.2051],[.1455,.205],[.1337,.2048],[.1219,.2047],[.11,.2046],[.0982,.2045],[.0864,.2044],[.0746,.2042],[.0627,.2041],[.0509,.204],[.0391,.2039],[.0273,.2038],[.0154,.2037],[.0036,.2036],[-.0082,.2034],[-.02,.2033],[-.0319,.2032],[-.0437,.2031],[-.0555,.2029],[-.0673,.2028],[-.0792,.2027],[-.091,.2026],[-.1028,.2025],[-.1146,.2024],[-.1265,.2023],[-.1383,.2021],[-.1501,.202],[-.1619,.2019],[-.1738,.2018],[-.1856,.2017],[-.1974,.2015],[-.2092,.2014],[-.2211,.2013],[-.2329,.2012],[-.2447,.2011],[-.2565,.201],[-.2684,.2009],[-.2802,.2007],[-.292,.2006],[-.3038,.2005],[-.3157,.2004],[-.3275,.2003],[-.3393,.2002],[-.3511,.2001],[-.363,.1999],[-.3748,.1998],[-.3866,.1997],[-.3984,.1996],[-.4103,.1995],[-.4221,.1994],[-.4339,.1993],[-.4457,.1991],[-.4576,.199],[-.4694,.1989],[-.4812,.1988],[-.493,.1987],[-.5049,.1986],[-.5167,.1985],[-.5285,.1984],[-.5403,.1982],[-.5522,.1981],[-.564,.198],[-.5758,.1979],[-.5876,.1978],[-.5995,.1977],[-.6113,.1976],[-.6231,.1975],[-.6349,.1974],[-.6468,.1973],[-.6586,.1971],[-.6704,.197],[-.6822,.1969],[-.6941,.1968],[-.7059,.1967],[-.7177,.1966],[-.7295,.1965],[-.7414,.1964],[-.7532,.1963],[-.765,.1962],[-.7768,.196],[-.7887,.1959],[-.8005,.1958],[-.8123,.1957],[-.8241,.1956],[-.836,.1955],[-.8478,.1954],[-.8596,.1953],[-.8715,.1952],[-.8833,.1951],[-.8951,.1949],[-.9069,.1948],[-.9188,.1947],[-.9306,.1946],[-.9424,.1945],[-.9542,.1944],[-.9661,.1943],[-.9779,.1942],[-.9897,.1941],[-1.0015,.194],[-1.0134,.1939],[-1.0252,.1938],[-1.037,.1936],[-1.0488,.1935],[-1.0607,.1934],[-1.0725,.1933],[-1.0843,.1932],[-1.0961,.1931]],at:[[0,0]],fins:[],finsAround:0,finsFrom:null,engines:{ring:2,centre:!1,f:.5,colour:[44,40,35],profile:[[-1.0981,.178],[-1.102,.1792],[-1.106,.1804],[-1.1099,.1829],[-1.1139,.1841],[-1.1178,.1854],[-1.1217,.1878],[-1.1257,.1903],[-1.1296,.1903],[-1.1336,.1928],[-1.1375,.1927],[-1.1415,.1952],[-1.1454,.1977],[-1.1493,.1977],[-1.1533,.1989],[-1.1572,.2001],[-1.1612,.2001],[-1.1651,.2026],[-1.169,.2025],[-1.173,.2037],[-1.1769,.205],[-1.1809,.2049],[-1.1848,.2061],[-1.1888,.2074],[-1.1927,.2086],[-1.1966,.2085],[-1.2006,.211],[-1.2045,.211],[-1.2085,.2109],[-1.2124,.2122],[-1.2163,.2134],[-1.2203,.2133],[-1.2242,.2133],[-1.2282,.2133],[-1.2321,.2082],[-1.2361,.1906],[-1.24,.1379]]}},{name:"booster",uv:[.612,.25,.9179,1],top:.4135,end:-1.0981,profile:[[.4135,.0016],[.4017,.009],[.3899,.0182],[.3781,.0264],[.3662,.0345],[.3544,.0426],[.3426,.0507],[.3308,.0587],[.3189,.0664],[.3071,.0742],[.2953,.0822],[.2835,.0903],[.2716,.0983],[.2598,.1064],[.248,.1142],[.2362,.1214],[.2243,.1275],[.2125,.1321],[.2007,.1346],[.1889,.1356],[.177,.1355],[.1652,.1345],[.1534,.1334],[.1416,.1328],[.1297,.1325],[.1179,.1325],[.1061,.1324],[.0943,.1323],[.0824,.1322],[.0706,.1322],[.0588,.1325],[.047,.1333],[.0351,.134],[.0233,.1344],[.0115,.1344],[-3e-4,.1344],[-.0122,.1343],[-.024,.1345],[-.0358,.1352],[-.0476,.136],[-.0595,.1364],[-.0713,.1365],[-.0831,.1366],[-.0949,.1368],[-.1068,.137],[-.1186,.1369],[-.1304,.1369],[-.1422,.1375],[-.1541,.1381],[-.1659,.1384],[-.1777,.1385],[-.1895,.1384],[-.2014,.1383],[-.2132,.1383],[-.225,.1384],[-.2368,.1389],[-.2487,.1397],[-.2605,.1402],[-.2723,.1404],[-.2841,.1403],[-.296,.1403],[-.3078,.1402],[-.3196,.1402],[-.3314,.1405],[-.3433,.1412],[-.3551,.1419],[-.3669,.1423],[-.3787,.1423],[-.3906,.1422],[-.4024,.1422],[-.4142,.1421],[-.426,.1421],[-.4379,.1425],[-.4497,.1432],[-.4615,.1439],[-.4733,.1442],[-.4852,.1442],[-.497,.1441],[-.5088,.144],[-.5206,.144],[-.5325,.144],[-.5443,.1443],[-.5561,.1449],[-.5679,.1457],[-.5798,.146],[-.5916,.146],[-.6034,.146],[-.6152,.1459],[-.6271,.1458],[-.6389,.1458],[-.6507,.1459],[-.6625,.1464],[-.6744,.1471],[-.6862,.1477],[-.698,.1479],[-.7098,.1478],[-.7217,.1478],[-.7335,.148],[-.7453,.1486],[-.7571,.1494],[-.769,.1498],[-.7808,.1499],[-.7926,.1498],[-.8044,.1497],[-.8163,.1496],[-.8281,.1496],[-.8399,.1498],[-.8517,.1504],[-.8636,.1517],[-.8754,.1537],[-.8872,.1562],[-.899,.1592],[-.9109,.1625],[-.9227,.1659],[-.9345,.1692],[-.9463,.1724],[-.9582,.1752],[-.97,.1775],[-.9818,.1791],[-.9936,.1799],[-1.0055,.1798],[-1.0173,.1785],[-1.0291,.176],[-1.0409,.172],[-1.0528,.1664],[-1.0646,.1592],[-1.0764,.1512],[-1.0882,.1438],[-1.0961,.14]],at:[[1.0297,.5171],[2.6005,.5171],[-1.0297,.5171],[-2.6005,.5171]],fins:[{side:-1,uv:[.9179,.8867,.9936,1],x0:-.24,x1:.0013,y0:-.8577,y1:-1.0863,outline:[[-.8577,.1562,.1502],[-.8636,.1587,.1509],[-.8695,.1613,.1519],[-.8754,.1638,.153],[-.8813,.1689,.1542],[-.8872,.1714,.1556],[-.8931,.1739,.1571],[-.899,.179,.1587],[-.905,.1815,.1603],[-.9109,.1841,.162],[-.9168,.1892,.1638],[-.9227,.1917,.1655],[-.9286,.1943,.1672],[-.9345,.1968,.1689],[-.9404,.2019,.1706],[-.9463,.2044,.1722],[-.9523,.2069,.1737],[-.9582,.212,.1751],[-.9641,.2146,.1763],[-.97,.2171,.1775],[-.9759,.2196,.1784],[-.9818,.2247,.1792],[-.9877,.2273,.1798],[-.9936,.2298,.1801],[-.9996,.2349,.1802],[-1.0055,.2374,.1801],[-1.0114,.2374,.1796],[-1.0173,.2374,.1789],[-1.0232,.2374,.1778],[-1.0291,.2374,.1764],[-1.035,.2374,.1747],[-1.0409,.2374,.1725],[-1.0469,.2374,.17],[-1.0528,.2374,.167],[-1.0587,.2374,.1636],[-1.0646,.2374,.1599],[-1.0705,.2374,.1559],[-1.0764,.2044,.1519],[-1.0823,.1511,.148],[-1.0843,.146,.1468]]}],finsAround:2,finsFrom:null,engines:{ring:2,centre:!1,f:.5,colour:[60,59,58],profile:[[-1.0981,.13],[-1.102,.1274],[-1.106,.1299],[-1.1099,.1324],[-1.1139,.1324],[-1.1178,.1248],[-1.1217,.1248],[-1.1257,.1273],[-1.1296,.1298],[-1.1336,.1323],[-1.1375,.1348],[-1.1415,.1373],[-1.1454,.1398],[-1.1493,.1398],[-1.1533,.1422],[-1.1572,.1447],[-1.1612,.1447],[-1.1651,.1472],[-1.169,.1497],[-1.173,.1497],[-1.1769,.1522],[-1.1809,.1521],[-1.1848,.1546],[-1.1888,.1546],[-1.1927,.1571],[-1.1966,.157],[-1.2006,.1595],[-1.2045,.1595],[-1.2085,.1595],[-1.2124,.1619],[-1.2163,.1619],[-1.2203,.1569],[-1.2242,.1343]]}}],badge:{y:.9137,d:.3654,r:.2436},band:[.6978,.7168],head:{top:1.6,cut:1.1295,mean:.7207,r:.2563}},cz3b:{id:"long-march-3b",shape:"cz3b",atlas:{w:1237,h:1024,cap:[.9951,.9941,.9984,.998]},parts:[{name:"core",uv:[0,0,.6209,1],top:1.6,end:-1.2151,profile:[[1.6,.0174],[1.5885,.0445],[1.577,.0633],[1.5656,.0779],[1.5541,.0909],[1.5426,.1025],[1.5311,.1132],[1.5196,.123],[1.5081,.132],[1.4967,.1404],[1.4852,.1483],[1.4737,.1559],[1.4622,.1632],[1.4507,.1703],[1.4392,.1771],[1.4278,.1835],[1.4163,.1897],[1.4048,.1958],[1.3933,.2018],[1.3818,.2076],[1.3704,.2131],[1.3589,.2183],[1.3474,.2234],[1.3359,.2283],[1.3244,.2329],[1.3129,.2372],[1.3015,.241],[1.29,.2443],[1.2785,.2466],[1.267,.2478],[1.2555,.2481],[1.244,.2481],[1.2326,.2481],[1.2211,.248],[1.2096,.2479],[1.1981,.2478],[1.1866,.2477],[1.1751,.2476],[1.1637,.2475],[1.1522,.2474],[1.1407,.2474],[1.1292,.2473],[1.1177,.2472],[1.1063,.2471],[1.0948,.2471],[1.0833,.2473],[1.0718,.2481],[1.0603,.2489],[1.0488,.2493],[1.0374,.2489],[1.0259,.2484],[1.0144,.248],[1.0029,.2477],[.9914,.2466],[.9799,.2438],[.9685,.2389],[.957,.2325],[.9455,.2257],[.934,.2189],[.9225,.2123],[.9111,.2059],[.8996,.1994],[.8881,.1928],[.8766,.1863],[.8651,.1804],[.8536,.1756],[.8422,.1725],[.8307,.1715],[.8192,.1724],[.8077,.1746],[.7962,.1766],[.7847,.1777],[.7733,.1776],[.7618,.1767],[.7503,.1753],[.7388,.174],[.7273,.1734],[.7158,.1731],[.7044,.1731],[.6929,.1731],[.6814,.1734],[.6699,.1738],[.6584,.174],[.647,.1742],[.6355,.1742],[.624,.1742],[.6125,.1741],[.601,.174],[.5895,.174],[.5781,.1739],[.5666,.1738],[.5551,.1738],[.5436,.1737],[.5321,.1737],[.5206,.1736],[.5092,.1735],[.4977,.1735],[.4862,.1734],[.4747,.1734],[.4632,.1733],[.4518,.1733],[.4403,.1733],[.4288,.1737],[.4173,.1746],[.4058,.1757],[.3943,.1764],[.3829,.176],[.3714,.1748],[.3599,.1736],[.3484,.1729],[.3369,.1727],[.3254,.1726],[.314,.1725],[.3025,.1725],[.291,.1724],[.2795,.1723],[.268,.1723],[.2565,.1724],[.2451,.1728],[.2336,.1732],[.2221,.1735],[.2106,.1735],[.1991,.1734],[.1877,.1734],[.1762,.1734],[.1647,.1733],[.1532,.1733],[.1417,.1734],[.1302,.1737],[.1188,.1741],[.1073,.1743],[.0958,.1743],[.0843,.1741],[.0728,.1741],[.0613,.1742],[.0499,.1742],[.0384,.1743],[.0269,.1746],[.0154,.1751],[.0039,.1751],[-.0075,.1745],[-.019,.1735],[-.0305,.1727],[-.042,.1719],[-.0535,.1712],[-.065,.1705],[-.0764,.1699],[-.0879,.1693],[-.0994,.1687],[-.1109,.1682],[-.1224,.1677],[-.1339,.1673],[-.1453,.1669],[-.1568,.1665],[-.1683,.1661],[-.1798,.1658],[-.1913,.1654],[-.2027,.1652],[-.2142,.1649],[-.2257,.1647],[-.2372,.1645],[-.2487,.1643],[-.2602,.1641],[-.2716,.164],[-.2831,.1639],[-.2946,.1638],[-.3061,.1637],[-.3176,.1637],[-.3291,.1637],[-.3405,.1637],[-.352,.1637],[-.3635,.1637],[-.375,.1637],[-.3865,.1638],[-.398,.1639],[-.4094,.164],[-.4209,.1641],[-.4324,.1642],[-.4439,.1643],[-.4554,.1645],[-.4668,.1646],[-.4783,.1648],[-.4898,.165],[-.5013,.1652],[-.5128,.1653],[-.5243,.1656],[-.5357,.1658],[-.5472,.166],[-.5587,.1662],[-.5702,.1664],[-.5817,.1666],[-.5932,.1669],[-.6046,.1671],[-.6161,.1673],[-.6276,.1676],[-.6391,.1678],[-.6506,.1681],[-.662,.1683],[-.6735,.1685],[-.685,.1688],[-.6965,.169],[-.708,.1692],[-.7195,.1694],[-.7309,.1697],[-.7424,.1699],[-.7539,.1701],[-.7654,.1703],[-.7769,.1705],[-.7884,.1707],[-.7998,.1708],[-.8113,.171],[-.8228,.1712],[-.8343,.1713],[-.8458,.1715],[-.8573,.1716],[-.8687,.1717],[-.8802,.1718],[-.8917,.1719],[-.9032,.1719],[-.9147,.172],[-.9261,.172],[-.9376,.172],[-.9491,.172],[-.9606,.172],[-.9721,.172],[-.9836,.1719],[-.995,.1718],[-1.0065,.1715],[-1.018,.171],[-1.0295,.1704],[-1.041,.1701],[-1.0525,.1709],[-1.0639,.1729],[-1.0754,.1758],[-1.0869,.1786],[-1.0984,.1792],[-1.1099,.1746],[-1.1213,.1659],[-1.1328,.1608],[-1.1443,.1637],[-1.1558,.1708],[-1.1673,.1781],[-1.1788,.1843],[-1.1902,.1893],[-1.2017,.1929],[-1.2132,.1951]],at:[[0,0]],fins:[],finsAround:0,finsFrom:null,engines:{ring:4,centre:!1,f:.45,colour:[46,44,42],profile:[[-1.2151,.1986],[-1.2189,.2],[-1.2228,.2],[-1.2266,.2014],[-1.2304,.197],[-1.2343,.1868],[-1.2381,.1649]]}},{name:"booster",uv:[.6209,.4502,.9313,1],top:-.0363,end:-1.1118,profile:[[-.0363,.0057],[-.0477,.0241],[-.0592,.0337],[-.0707,.0416],[-.0822,.0486],[-.0937,.0552],[-.1051,.0617],[-.1166,.0681],[-.1281,.0747],[-.1396,.0814],[-.1511,.0881],[-.1626,.0944],[-.174,.0998],[-.1855,.1037],[-.197,.1058],[-.2085,.1066],[-.22,.1067],[-.2315,.1067],[-.2429,.1066],[-.2544,.1068],[-.2659,.1073],[-.2774,.1083],[-.2889,.1091],[-.3004,.1094],[-.3118,.1094],[-.3233,.1094],[-.3348,.1093],[-.3463,.1093],[-.3578,.1092],[-.3692,.1092],[-.3807,.1092],[-.3922,.1092],[-.4037,.1091],[-.4152,.1091],[-.4267,.109],[-.4381,.109],[-.4496,.109],[-.4611,.1089],[-.4726,.1089],[-.4841,.1088],[-.4956,.1088],[-.507,.1088],[-.5185,.1088],[-.53,.1087],[-.5415,.1087],[-.553,.1086],[-.5644,.1086],[-.5759,.1086],[-.5874,.1085],[-.5989,.1085],[-.6104,.1086],[-.6219,.1088],[-.6333,.1093],[-.6448,.1101],[-.6563,.1108],[-.6678,.1111],[-.6793,.1109],[-.6908,.1103],[-.7022,.11],[-.7137,.1103],[-.7252,.1107],[-.7367,.111],[-.7482,.111],[-.7596,.1109],[-.7711,.1109],[-.7826,.1109],[-.7941,.1108],[-.8056,.1108],[-.8171,.1107],[-.8285,.1107],[-.84,.1108],[-.8515,.1112],[-.863,.1122],[-.8745,.1136],[-.886,.1148],[-.8974,.1156],[-.9089,.1162],[-.9204,.1166],[-.9319,.1167],[-.9434,.1166],[-.9549,.1164],[-.9663,.116],[-.9778,.1156],[-.9893,.1151],[-1.0008,.1146],[-1.0123,.1141],[-1.0237,.1137],[-1.0352,.1133],[-1.0467,.1131],[-1.0582,.1128],[-1.0697,.1114],[-1.0812,.1064],[-1.0926,.0968],[-1.1041,.0871],[-1.1118,.0826]],at:[[.9146,.4364],[2.4853,.4364],[-.9146,.4364],[-2.4853,.4364]],fins:[{side:-1,uv:[.9313,.9131,.9935,1],x0:-.225,x1:.0015,y0:-.8802,y1:-1.0505,outline:[[-.8802,.1162,.1139],[-.886,.122,.1145],[-.8917,.1279,.115],[-.8974,.1338,.1154],[-.9032,.1397,.1158],[-.9089,.1456,.116],[-.9147,.1514,.1163],[-.9204,.1544,.1164],[-.9261,.1632,.1165],[-.9319,.1691,.1166],[-.9376,.175,.1166],[-.9434,.1809,.1166],[-.9491,.1868,.1165],[-.9549,.1926,.1163],[-.9606,.1985,.1162],[-.9663,.2044,.116],[-.9721,.2132,.1159],[-.9778,.2191,.1156],[-.9836,.222,.1154],[-.9893,.222,.1152],[-.995,.222,.115],[-1.0008,.222,.1147],[-1.0065,.222,.1145],[-1.0123,.222,.1143],[-1.018,.222,.1141],[-1.0237,.222,.1139],[-1.0295,.222,.1137],[-1.0352,.222,.1136],[-1.041,.222,.1135],[-1.0467,.1132,.1134],[-1.0486,.1132,.1133]]}],finsAround:2,finsFrom:null,engines:{ring:0,centre:!0,f:1,colour:[46,44,42],profile:[[-1.1118,.0747],[-1.1156,.0835],[-1.1194,.0893],[-1.1233,.0805],[-1.1271,.0688],[-1.1309,.0688],[-1.1347,.0717],[-1.1386,.0717],[-1.1424,.0746],[-1.1462,.0775],[-1.1501,.0775],[-1.1539,.0804],[-1.1577,.0834],[-1.1615,.0833],[-1.1654,.0863],[-1.1692,.0892],[-1.173,.0892],[-1.1768,.0921],[-1.1807,.0921],[-1.1845,.095],[-1.1883,.095],[-1.1922,.092],[-1.196,.0833],[-1.1998,.057]]}}],badge:{y:.9137,d:.312,r:.208},band:[.7245,.7435],head:{top:1.6,cut:1.1028,mean:.7484,r:.2618}},heavy:{id:"starship",shape:"heavy",atlas:{w:1029,h:1136,cap:[.9942,.9947,.9981,.9982]},parts:[{name:"core",uv:[0,.0986,.7464,1],top:1.6,end:-1.1224,profile:[[1.6,.0103],[1.5884,.0383],[1.5769,.0539],[1.5653,.0677],[1.5537,.0807],[1.5422,.0926],[1.5306,.1039],[1.519,.1146],[1.5075,.1248],[1.4959,.1347],[1.4843,.1444],[1.4727,.1536],[1.4612,.1626],[1.4496,.1712],[1.438,.1796],[1.4265,.1874],[1.4149,.1949],[1.4033,.2021],[1.3918,.2091],[1.3802,.216],[1.3686,.223],[1.3571,.2298],[1.3455,.2364],[1.3339,.2426],[1.3224,.2485],[1.3108,.254],[1.2992,.2593],[1.2877,.2642],[1.2761,.2688],[1.2645,.2731],[1.253,.2771],[1.2414,.2808],[1.2298,.2843],[1.2182,.2875],[1.2067,.2904],[1.1951,.2931],[1.1835,.2955],[1.172,.2978],[1.1604,.2998],[1.1488,.3015],[1.1373,.3031],[1.1257,.3045],[1.1141,.3057],[1.1026,.3067],[1.091,.3075],[1.0794,.3082],[1.0679,.3087],[1.0563,.3091],[1.0447,.3093],[1.0332,.3094],[1.0216,.3094],[1.01,.3092],[.9985,.309],[.9869,.3088],[.9753,.3085],[.9637,.3083],[.9522,.3081],[.9406,.308],[.929,.3082],[.9175,.3086],[.9059,.309],[.8943,.309],[.8828,.3089],[.8712,.3087],[.8596,.3085],[.8481,.3084],[.8365,.3085],[.8249,.3087],[.8134,.3088],[.8018,.309],[.7902,.3091],[.7787,.309],[.7671,.3087],[.7555,.3085],[.744,.3083],[.7324,.3081],[.7208,.308],[.7092,.3081],[.6977,.3082],[.6861,.3082],[.6745,.3082],[.663,.3083],[.6514,.3084],[.6398,.3083],[.6283,.3081],[.6167,.308],[.6051,.308],[.5936,.3081],[.582,.3082],[.5704,.308],[.5589,.3078],[.5473,.3077],[.5357,.3078],[.5242,.3079],[.5126,.308],[.501,.308],[.4895,.3081],[.4779,.3082],[.4663,.3082],[.4547,.3083],[.4432,.3084],[.4316,.3085],[.42,.3084],[.4085,.3084],[.3969,.3085],[.3853,.3086],[.3738,.3085],[.3622,.3083],[.3506,.3081],[.3391,.3078],[.3275,.3076],[.3159,.3076],[.3044,.3078],[.2928,.3083],[.2812,.3086],[.2697,.3086],[.2581,.3084],[.2465,.3082],[.2349,.3079],[.2234,.3077],[.2118,.3077],[.2002,.3079],[.1887,.3084],[.1771,.3087],[.1655,.3087],[.154,.3085],[.1424,.3083],[.1308,.308],[.1193,.3078],[.1077,.3076],[.0961,.3075],[.0846,.3075],[.073,.3077],[.0614,.3077],[.0499,.3078],[.0383,.3079],[.0267,.308],[.0152,.308],[.0036,.308],[-.008,.3082],[-.0196,.3083],[-.0311,.3083],[-.0427,.3084],[-.0543,.3084],[-.0658,.3082],[-.0774,.3081],[-.089,.308],[-.1005,.308],[-.1121,.3081],[-.1237,.3082],[-.1352,.3082],[-.1468,.3081],[-.1584,.3082],[-.1699,.3083],[-.1815,.3083],[-.1931,.3084],[-.2046,.3085],[-.2162,.3086],[-.2278,.3087],[-.2393,.3088],[-.2509,.3089],[-.2625,.3089],[-.2741,.3089],[-.2856,.3089],[-.2972,.3091],[-.3088,.3092],[-.3203,.3093],[-.3319,.3096],[-.3435,.31],[-.355,.3105],[-.3666,.3108],[-.3782,.3109],[-.3897,.3107],[-.4013,.3105],[-.4129,.3103],[-.4244,.3101],[-.436,.3098],[-.4476,.3096],[-.4591,.3094],[-.4707,.3091],[-.4823,.3089],[-.4938,.3087],[-.5054,.3085],[-.517,.3083],[-.5286,.308],[-.5401,.3078],[-.5517,.3076],[-.5633,.3074],[-.5748,.3071],[-.5864,.3069],[-.598,.3067],[-.6095,.3065],[-.6211,.3063],[-.6327,.306],[-.6442,.3058],[-.6558,.3056],[-.6674,.3054],[-.6789,.3052],[-.6905,.3049],[-.7021,.3047],[-.7136,.3045],[-.7252,.3043],[-.7368,.3041],[-.7484,.3038],[-.7599,.3036],[-.7715,.3034],[-.7831,.3032],[-.7946,.303],[-.8062,.3027],[-.8178,.3025],[-.8293,.3023],[-.8409,.3021],[-.8525,.3019],[-.864,.3017],[-.8756,.3014],[-.8872,.3012],[-.8987,.301],[-.9103,.3008],[-.9219,.3006],[-.9334,.3004],[-.945,.3002],[-.9566,.3],[-.9681,.2997],[-.9797,.2995],[-.9913,.2993],[-1.0029,.2991],[-1.0144,.2989],[-1.026,.2987],[-1.0376,.2985],[-1.0491,.2983],[-1.0607,.2981],[-1.0723,.2979],[-1.0838,.2976],[-1.0954,.2974],[-1.107,.2972],[-1.1185,.297],[-1.1224,.297]],at:[[0,0]],fins:[{side:-1,uv:[.7464,.8477,.9252,1],x0:-.4382,x1:0,y0:1.3532,y1:1.0197,outline:[[1.3532,.2286,.2293],[1.3474,.2334,.2327],[1.3416,.2405,.2359],[1.3359,.2477,.2391],[1.3301,.2548,.2421],[1.3243,.2619,.2451],[1.3185,.2691,.2481],[1.3127,.2762,.2509],[1.3069,.2834,.2537],[1.3012,.2905,.2563],[1.2954,.2976,.2589],[1.2896,.3048,.2615],[1.2838,.312,.2639],[1.278,.3191,.2663],[1.2722,.3262,.2686],[1.2664,.3334,.2709],[1.2607,.3405,.273],[1.2549,.3477,.2751],[1.2491,.3548,.2772],[1.2433,.362,.2791],[1.2375,.3691,.281],[1.2317,.3762,.2828],[1.226,.3834,.2846],[1.2202,.3905,.2863],[1.2144,.3977,.2879],[1.2086,.4024,.2895],[1.2028,.4096,.291],[1.197,.4143,.2925],[1.1913,.4191,.2939],[1.1855,.4191,.2952],[1.1797,.4191,.2965],[1.1739,.4215,.2977],[1.1681,.4215,.2989],[1.1623,.4215,.3],[1.1566,.4239,.301],[1.1508,.4239,.302],[1.145,.4239,.303],[1.1392,.4263,.3039],[1.1334,.4263,.3047],[1.1276,.4286,.3056],[1.1218,.4286,.3063],[1.1161,.431,.307],[1.1103,.431,.3077],[1.1045,.431,.3083],[1.0987,.4334,.3089],[1.0929,.4334,.3094],[1.0871,.4334,.3099],[1.0814,.4358,.3104],[1.0756,.4358,.3108],[1.0698,.4334,.3112],[1.064,.431,.3115],[1.0582,.4191,.3118],[1.0524,.4096,.3121],[1.0467,.3953,.3123],[1.0409,.3834,.3125],[1.0351,.3715,.3127],[1.0293,.3596,.3128],[1.0235,.312,.3129],[1.0216,.312,.313]]},{side:1,uv:[.7464,.6937,.9252,.846],x0:0,x1:.4382,y0:1.3532,y1:1.0197,outline:[[1.3532,.2334,.2293],[1.3474,.2405,.2327],[1.3416,.25,.2359],[1.3359,.2572,.2391],[1.3301,.2619,.2421],[1.3243,.2691,.2451],[1.3185,.2762,.2481],[1.3127,.2834,.2509],[1.3069,.2905,.2537],[1.3012,.2976,.2563],[1.2954,.3048,.2589],[1.2896,.312,.2615],[1.2838,.3191,.2639],[1.278,.3262,.2663],[1.2722,.3334,.2686],[1.2664,.3405,.2709],[1.2607,.3453,.273],[1.2549,.3524,.2751],[1.2491,.3596,.2772],[1.2433,.3691,.2791],[1.2375,.3739,.281],[1.2317,.381,.2828],[1.226,.3881,.2846],[1.2202,.3953,.2863],[1.2144,.4024,.2879],[1.2086,.4096,.2895],[1.2028,.4143,.291],[1.197,.4167,.2925],[1.1913,.4191,.2939],[1.1855,.4191,.2952],[1.1797,.4191,.2965],[1.1739,.4215,.2977],[1.1681,.4215,.2989],[1.1623,.4239,.3],[1.1566,.4239,.301],[1.1508,.4239,.302],[1.145,.4263,.303],[1.1392,.4263,.3039],[1.1334,.4263,.3047],[1.1276,.4286,.3056],[1.1218,.4286,.3063],[1.1161,.431,.307],[1.1103,.431,.3077],[1.1045,.431,.3083],[1.0987,.4334,.3089],[1.0929,.4334,.3094],[1.0871,.4334,.3099],[1.0814,.4358,.3104],[1.0756,.4358,.3108],[1.0698,.431,.3112],[1.064,.4239,.3115],[1.0582,.4143,.3118],[1.0524,.4024,.3121],[1.0467,.3905,.3123],[1.0409,.3786,.3125],[1.0351,.3667,.3127],[1.0293,.3548,.3128],[1.0235,.3143,.3129],[1.0216,.3143,.313]]},{side:-1,uv:[.7464,.3477,.9922,.6919],x0:-.5301,x1:0,y0:-.3743,y1:-1.1282,outline:[[-.3743,.3059,.3036],[-.3801,.308,.3037],[-.3859,.3101,.3038],[-.3917,.3101,.3038],[-.3974,.3122,.3038],[-.4032,.3143,.3038],[-.409,.3164,.3038],[-.4148,.3206,.3038],[-.4206,.3226,.3038],[-.4264,.3248,.3038],[-.4322,.3268,.3038],[-.4379,.3289,.3038],[-.4437,.3331,.3038],[-.4495,.3373,.3038],[-.4553,.3415,.3038],[-.4611,.3457,.3038],[-.4669,.3499,.3038],[-.4726,.3541,.3038],[-.4784,.3583,.3038],[-.4842,.3625,.3038],[-.49,.3666,.3038],[-.4958,.3708,.3038],[-.5016,.3729,.3038],[-.5073,.3771,.3038],[-.5131,.3813,.3038],[-.5189,.3855,.3038],[-.5247,.3897,.3038],[-.5305,.3939,.3038],[-.5363,.3981,.3038],[-.5421,.4023,.3038],[-.5478,.4064,.3038],[-.5536,.4106,.3038],[-.5594,.4148,.3038],[-.5652,.419,.3038],[-.571,.4232,.3038],[-.5768,.4274,.3038],[-.5825,.4316,.3038],[-.5883,.4358,.3038],[-.5941,.4379,.3038],[-.5999,.4421,.3038],[-.6057,.4463,.3038],[-.6115,.4504,.3038],[-.6172,.4546,.3038],[-.623,.4588,.3038],[-.6288,.463,.3038],[-.6346,.4672,.3038],[-.6404,.4714,.3038],[-.6462,.4756,.3038],[-.6519,.4777,.3038],[-.6577,.4819,.3038],[-.6635,.4861,.3038],[-.6693,.4903,.3038],[-.6751,.4944,.3038],[-.6809,.4986,.3038],[-.6867,.5028,.3038],[-.6924,.5049,.3038],[-.6982,.507,.3038],[-.704,.5091,.3038],[-.7098,.5091,.3038],[-.7156,.5091,.3038],[-.7214,.5091,.3038],[-.7271,.5091,.3038],[-.7329,.5091,.3038],[-.7387,.5091,.3038],[-.7445,.5112,.3038],[-.7503,.5112,.3038],[-.7561,.5112,.3038],[-.7618,.5112,.3038],[-.7676,.5112,.3038],[-.7734,.5133,.3038],[-.7792,.5133,.3038],[-.785,.5133,.3038],[-.7908,.5133,.3038],[-.7966,.5133,.3038],[-.8023,.5154,.3038],[-.8081,.5154,.3038],[-.8139,.5154,.3038],[-.8197,.5154,.3038],[-.8255,.5154,.3038],[-.8313,.5154,.3038],[-.837,.5175,.3038],[-.8428,.5175,.3038],[-.8486,.5175,.3038],[-.8544,.5175,.3038],[-.8602,.5175,.3038],[-.866,.5196,.3038],[-.8717,.5196,.3038],[-.8775,.5196,.3038],[-.8833,.5196,.3038],[-.8891,.5196,.3038],[-.8949,.5217,.3038],[-.9007,.5217,.3038],[-.9064,.5217,.3038],[-.9122,.5217,.3038],[-.918,.5217,.3038],[-.9238,.5238,.3038],[-.9296,.5238,.3038],[-.9354,.5238,.3038],[-.9412,.5238,.3038],[-.9469,.5259,.3038],[-.9527,.5259,.3038],[-.9585,.5259,.3038],[-.9643,.5259,.3038],[-.9701,.5259,.3038],[-.9759,.528,.3038],[-.9816,.528,.3038],[-.9874,.528,.3038],[-.9932,.5259,.3038],[-.999,.5217,.3038],[-1.0048,.5112,.3038],[-1.0106,.4986,.3038],[-1.0163,.484,.3038],[-1.0221,.4693,.3038],[-1.0279,.4546,.3038],[-1.0337,.4379,.3038],[-1.0395,.4253,.3038],[-1.0453,.4086,.3038],[-1.0511,.396,.3038],[-1.0568,.3813,.3038],[-1.0626,.3666,.3038],[-1.0684,.3541,.3038],[-1.0742,.3541,.3038],[-1.08,.3541,.3038],[-1.0858,.3541,.3038],[-1.0915,.3541,.3038],[-1.0973,.3541,.3038],[-1.1031,.3541,.3038],[-1.1089,.352,.3038],[-1.1147,.3436,.3038],[-1.1205,.3352,.3038],[-1.1262,.3268,.3038]]},{side:1,uv:[.7464,.0018,.9922,.346],x0:0,x1:.5301,y0:-.3743,y1:-1.1282,outline:[[-.3743,.308,.3036],[-.3801,.3101,.3037],[-.3859,.3122,.3038],[-.3917,.3143,.3038],[-.3974,.3164,.3038],[-.4032,.3185,.3038],[-.409,.3206,.3038],[-.4148,.3226,.3038],[-.4206,.3268,.3038],[-.4264,.3289,.3038],[-.4322,.331,.3038],[-.4379,.3331,.3038],[-.4437,.3373,.3038],[-.4495,.3394,.3038],[-.4553,.3436,.3038],[-.4611,.3478,.3038],[-.4669,.3499,.3038],[-.4726,.3541,.3038],[-.4784,.3583,.3038],[-.4842,.3625,.3038],[-.49,.3666,.3038],[-.4958,.3708,.3038],[-.5016,.375,.3038],[-.5073,.3792,.3038],[-.5131,.3834,.3038],[-.5189,.3876,.3038],[-.5247,.3918,.3038],[-.5305,.396,.3038],[-.5363,.4002,.3038],[-.5421,.4044,.3038],[-.5478,.4086,.3038],[-.5536,.4127,.3038],[-.5594,.4148,.3038],[-.5652,.4211,.3038],[-.571,.4253,.3038],[-.5768,.4295,.3038],[-.5825,.4316,.3038],[-.5883,.4358,.3038],[-.5941,.44,.3038],[-.5999,.4442,.3038],[-.6057,.4484,.3038],[-.6115,.4526,.3038],[-.6172,.4567,.3038],[-.623,.4609,.3038],[-.6288,.4651,.3038],[-.6346,.4693,.3038],[-.6404,.4735,.3038],[-.6462,.4756,.3038],[-.6519,.4798,.3038],[-.6577,.484,.3038],[-.6635,.4882,.3038],[-.6693,.4924,.3038],[-.6751,.4966,.3038],[-.6809,.5007,.3038],[-.6867,.5049,.3038],[-.6924,.507,.3038],[-.6982,.5091,.3038],[-.704,.5091,.3038],[-.7098,.5112,.3038],[-.7156,.5112,.3038],[-.7214,.5112,.3038],[-.7271,.5112,.3038],[-.7329,.5133,.3038],[-.7387,.5133,.3038],[-.7445,.5133,.3038],[-.7503,.5133,.3038],[-.7561,.5133,.3038],[-.7618,.5154,.3038],[-.7676,.5154,.3038],[-.7734,.5154,.3038],[-.7792,.5154,.3038],[-.785,.5154,.3038],[-.7908,.5154,.3038],[-.7966,.5175,.3038],[-.8023,.5175,.3038],[-.8081,.5175,.3038],[-.8139,.5175,.3038],[-.8197,.5175,.3038],[-.8255,.5175,.3038],[-.8313,.5175,.3038],[-.837,.5196,.3038],[-.8428,.5196,.3038],[-.8486,.5196,.3038],[-.8544,.5196,.3038],[-.8602,.5196,.3038],[-.866,.5196,.3038],[-.8717,.5217,.3038],[-.8775,.5217,.3038],[-.8833,.5217,.3038],[-.8891,.5217,.3038],[-.8949,.5217,.3038],[-.9007,.5217,.3038],[-.9064,.5238,.3038],[-.9122,.5238,.3038],[-.918,.5238,.3038],[-.9238,.5238,.3038],[-.9296,.5238,.3038],[-.9354,.5238,.3038],[-.9412,.5259,.3038],[-.9469,.5259,.3038],[-.9527,.5259,.3038],[-.9585,.5259,.3038],[-.9643,.5259,.3038],[-.9701,.528,.3038],[-.9759,.528,.3038],[-.9816,.528,.3038],[-.9874,.5259,.3038],[-.9932,.5238,.3038],[-.999,.5196,.3038],[-1.0048,.507,.3038],[-1.0106,.4924,.3038],[-1.0163,.4777,.3038],[-1.0221,.463,.3038],[-1.0279,.4484,.3038],[-1.0337,.4337,.3038],[-1.0395,.4211,.3038],[-1.0453,.4044,.3038],[-1.0511,.3897,.3038],[-1.0568,.375,.3038],[-1.0626,.3625,.3038],[-1.0684,.3562,.3038],[-1.0742,.3562,.3038],[-1.08,.3562,.3038],[-1.0858,.3562,.3038],[-1.0915,.3541,.3038],[-1.0973,.3541,.3038],[-1.1031,.3541,.3038],[-1.1089,.3499,.3038],[-1.1147,.3436,.3038],[-1.1205,.3352,.3038],[-1.1262,.3289,.3038]]}],finsAround:2,finsFrom:null,engines:{ring:3,centre:3,f:.3,colour:[75,68,59],profile:[[-1.1224,.3256],[-1.1262,.3204],[-1.1301,.3142],[-1.134,.31],[-1.1378,.3059],[-1.1417,.3017],[-1.1455,.2965],[-1.1494,.2883],[-1.1532,.2759],[-1.1571,.2636],[-1.161,.2533],[-1.1648,.2431],[-1.1687,.243],[-1.1725,.243],[-1.1764,.2439],[-1.1802,.2439],[-1.1841,.2438],[-1.1879,.2417],[-1.1918,.2396],[-1.1957,.2355],[-1.1995,.2293],[-1.2034,.2201],[-1.2072,.2058],[-1.2111,.1864],[-1.2149,.0845],[-1.2188,.0814],[-1.2226,.0784],[-1.2265,.0722],[-1.2304,.0651],[-1.2342,.0529],[-1.2381,.0325]]}}],badge:{y:.9137,d:.4632,r:.3088},band:[.6489,.6679],head:null}};var h0={falcon9:"falcon9",falconHeavy:"falcon-heavy",newGlenn:"new-glenn",vulcan:"vulcan",cz2f:"long-march-2f",cz5:"long-march-5",cz3b:"long-march-3b",heavy:"starship"},zh=Object.keys(h0);var dx=[64,18],Ml=(i,t,e)=>i+(t-i)*e;function kh(i,t){if(i.length<3)return i;let e=new Uint8Array(i.length);e[0]=e[i.length-1]=1;let n=[[0,i.length-1]];for(;n.length;){let[s,r]=n.pop(),[o,a]=i[s],[l,c]=i[r],d=l-o,h=c-a,u=Math.hypot(d,h)||1,f=-1,m=-1;for(let y=s+1;y<r;y++){let g=Math.abs(h*(i[y][0]-o)-d*(i[y][1]-a))/u;g>f&&(f=g,m=y)}f>t&&(e[m]=1,n.push([s,m],[m,r]))}return i.filter((s,r)=>e[r])}var fx=[.0015,.005];function px(i,t,e){let[n,s,r,o]=i.uv,a=kh(i.profile,e).map(([h,u])=>new at(Math.max(4e-4,u),h)).reverse();a.push(new at(1e-4,i.profile[0][0]+4e-4));let l=new gi(a,t),c=l.attributes.uv,d=l.attributes.position;for(let h=0;h<c.count;h++){let u=Math.min(1,Math.max(0,(d.getY(h)-i.end)/(i.top-i.end)));c.setXY(h,Ml(n,r,c.getX(h)),Ml(s,o,u))}return l}function mx(i,t,e){let n=i.profile[i.profile.length-1][1],s=new Mr(n,e);s.rotateX(Math.PI/2),s.translate(0,i.end,0);let[r,o,a,l]=t.cap,c=s.attributes.uv;for(let d=0;d<c.count;d++)c.setXY(d,(r+a)/2,(o+l)/2);return s}function gx(i,t){let e=new ii,n=i.outline.map(([h,u,f])=>{let m=t?t(h,f):0;return[h,Math.max(f,u)+m,f+m]});n.forEach(([h,u],f)=>f?e.lineTo(u,h):e.moveTo(u,h));for(let h=n.length-1;h>=0;h--)e.lineTo(n[h][2]-.004,n[h][0]);let s=new Ur(e),[r,o,a,l]=i.uv,c=s.attributes.position,d=s.attributes.uv;for(let h=0;h<c.count;h++){let u=c.getY(h),f=c.getX(h);if(t){let y=i.outline[0];for(let g of i.outline)Math.abs(g[0]-u)<Math.abs(y[0]-u)&&(y=g);f-=t(u,y[2])}let m=i.side*f;d.setXY(h,Ml(r,a,(m-i.x0)/(i.x1-i.x0)),Ml(o,l,(u-i.y1)/(i.y0-i.y1)))}return s}function xx(i,t){return t===4?i.side<0?[Math.PI,Math.PI/2,-Math.PI/2]:[0]:[i.side<0?Math.PI:0]}function yx(i,t,e){if(!i||i.profile.length<3)return[];let n=Math.max(...i.profile.map(([,d])=>d)),s=i.ring?n*(1-i.f):0,r=n-s,o=i.profile.filter(([,d])=>d-s>r*.25);if(o.length<3)return[];let a=kh(o,e).map(([d,h])=>new at(Math.max(4e-4,h-s),d)).reverse(),l=new gi(a,Math.max(10,t>>1)),c=[];if(i.ring)for(let d=0;d<i.ring;d++)c.push([s,d/i.ring*Math.PI*2+Math.PI/i.ring,1]);if(i.centre===!0)c.push([0,0,1]);else if(typeof i.centre=="number")for(let d=0;d<i.centre;d++)c.push([s*.38,d/i.centre*Math.PI*2,.62]);return c.map(([d,h,u])=>{let f=l.clone();return f.scale(u,1,u),f.translate(Math.sin(h)*d,(1-u)*.05,Math.cos(h)*d),f})}var _x=([i,t])=>new re().makeTranslation(Math.sin(i)*t,0,Math.cos(i)*t).multiply(new re().makeRotationY(i+Math.PI/2)),Ws=new Map;function qs(i,t){let e=`${i}|${t?1:0}`;if(Ws.has(e))return Ws.get(e);let n=lo[i],s=dx.map(c=>t?Math.max(12,c>>1):c).map((c,d)=>{let h=fx[d]*(t?1.6:1),u=[],f=[],m=n.parts.find(y=>y.name==="booster");for(let y of n.parts){let g=[px(y,c,h),mx(y,n.atlas,c)],p=y.fins.length?y:y.finsFrom==="booster"&&m?m:null;if(p)for(let x of p.fins){let _=p!==y?(S,A)=>{let b=y.profile[0];for(let T of y.profile)Math.abs(T[0]-S)<Math.abs(b[0]-S)&&(b=T);return b[1]-A}:null;for(let S of xx(x,p===y?y.finsAround:4)){let A=gx(x,_);A.rotateY(S),g.push(A)}}let M=yx(y.engines,c,h),E=y.name==="core"?[null]:y.at;for(let x of E){let _=x?_x(x):null;for(let S of g)u.push(_?S.clone().applyMatrix4(_):S);for(let S of M)f.push(_?S.clone().applyMatrix4(_):S)}}return{hull:bl(u),bells:f.length?bl(f):null}}),r=0,o=s[0].hull.attributes.position;for(let c=0;c<o.count;c++)r=Math.max(r,Math.hypot(o.getX(c),o.getZ(c)));let a=[];for(let c of n.parts)if(c.name!=="core"&&c.engines)for(let[d,h]of c.at){let u=Math.max(...c.engines.profile.map(([,f])=>f));a.push({x:Math.sin(d)*h,z:Math.cos(d)*h,r:u})}let l={levels:s,span:r,nozzles:a};return Ws.set(e,l),l}var Xs=new Map;function Hh(i){if(Xs.has(i))return Xs.get(i);let t=lo[i],e=t.parts.find(a=>a.name==="core"),n=a=>{let l=e.profile[0];for(let c of e.profile)Math.abs(c[0]-a)<Math.abs(l[0]-a)&&(l=c);return l[1]},s=i==="heavy"?-.25:0,r=[];for(let a of[0,Math.PI]){let c=[],d=[],h=[],u=t.badge.d;for(let m=0;m<=10;m++)for(let y=0;y<=10;y++){let g=(y/10-.5)*u,p=(m/10-.5)*u,M=t.badge.y+p,E=n(M)+.004,x=a+s+g/E;c.push(Math.sin(x)*E,M,Math.cos(x)*E),d.push(y/10,m/10)}for(let m=0;m<10;m++)for(let y=0;y<10;y++){let g=m*11+y,p=g+1,M=g+10+1,E=M+1;h.push(g,p,E,g,E,M)}let f=new fe;f.setAttribute("position",new jt(c,3)),f.setAttribute("uv",new jt(d,2)),f.setIndex(h),f.computeVertexNormals(),r.push(f)}let o=bl(r);return Xs.set(i,o),o}function Vh(i){let t=lo[i];if(!t?.head)return null;let e=t.parts.find(s=>s.name==="core").profile,n=s=>{for(let r=1;r<e.length;r++)if(e[r][0]<=s){let[o,a]=e[r-1],[l,c]=e[r];return o===l?c:c+(a-c)*(s-l)/(o-l)}return e[e.length-1][1]};return{cut:t.head.cut,top:t.head.top,r:n}}var vx=`
#ifdef MP_LIVERY
{
  float L = dot(diffuseColor.rgb, vec3(.2126, .7152, .0722));
  float rr = length(vObj.xz);
  float onCore = 1. - step(uCoreR, rr);
  float m = onCore * uHeadOn * smoothstep(uCut, uCut + uFeather, vObj.y) * (1. - smoothstep(uTop - uFeather, uTop, vObj.y));
  vec3 paint = uHead;
  if (uPatOn > .5) {
    float a = atan(vObj.x, vObj.z) / 6.2831853;
    float u1 = fract(a), u2 = fract(a + .5) - .5;
    float uu = fwidth(u1) <= fwidth(u2) + 1e-6 ? u1 : u2;
    paint = texture2D(uPat, vec2(uu, clamp((vObj.y - uSpan.x) / (uSpan.y - uSpan.x), 0., 1.))).rgb;
  }
  diffuseColor.rgb = mix(diffuseColor.rgb, paint * clamp(L / uMean, 0., 1.35), m);
  float b = onCore * step(uBand.x, vObj.y) * step(vObj.y, uBand.y);
  diffuseColor.rgb = mix(diffuseColor.rgb, uBandC * clamp(L / .7, .55, 1.3), b);
}
#endif`;function Gh(i,{near:t,envMap:e,head:n,band:s,pattern:r}){let o=lo[i],a=i==="heavy",l=o.parts.find(m=>m.name==="core"),c=Math.max(...l.profile.map(([,m])=>m))*1.06,d=t?Fr:zn,h=new d({metalness:1,roughness:1,side:qe,alphaTest:.5,envMap:e,envMapIntensity:a?2.6:.95,...t?{clearcoat:a?0:.3,clearcoatRoughness:.35,bumpScale:a?0:1.1}:{}}),u=2.84/120,f={uHeadOn:{value:n&&o.head?1:0},uHead:{value:new Xt(n??"#ffffff")},uMean:{value:o.head?.mean??.7},uCut:{value:o.head?.cut??99},uTop:{value:o.head&&o.head.top<1.59?o.head.top:99},uFeather:{value:.4*u},uCoreR:{value:c},uBand:{value:new at(o.band[0],o.band[1])},uBandC:{value:new Xt(s??"#888888")},uPat:{value:r?.texture??null},uPatOn:{value:r?.texture?1:0},uSpan:{value:new at(o.head?.cut??0,o.head?.top??1)},uDim:{value:1}};return a&&h.color.setScalar(1.35),h.userData.livery=f,h.defines={MP_LIVERY:""},h.onBeforeCompile=m=>{Object.assign(m.uniforms,f),m.vertexShader=m.vertexShader.replace("#include <common>",`#include <common>
varying vec3 vObj;`).replace("#include <begin_vertex>",`#include <begin_vertex>
vObj = position;`),m.fragmentShader=m.fragmentShader.replace("#include <common>",`#include <common>
varying vec3 vObj;
uniform float uHeadOn, uMean, uCut, uTop, uFeather, uCoreR, uPatOn, uDim;
uniform vec3 uHead, uBandC;
uniform vec2 uBand, uSpan;
uniform sampler2D uPat;`).replace("#include <map_fragment>","#include <map_fragment>"+vx).replace("#include <opaque_fragment>",`outgoingLight *= uDim;
#include <opaque_fragment>`)},h.customProgramCacheKey=()=>`mp-hull-${t?1:0}`,h}var Wh=(i,t,e)=>`${i}art/rockets/${h0[t]}-${e}.webp`,Xh=(i,t)=>`${i}art/rockets/${h0[t]}-mat.webp`;var qh={openai:"#6aa8ff",anthropic:"#ff9a6a",zhipuai:"#63d69c",xai:"#b9a7ff",kimi:"#ff8fcf",google:"#ffd166",meta:"#7fd3ff",alibaba:"#ffab5c",deepseek:"#7d93ff",xiaomi:"#ff9a4a",minimax:"#ff6f99",tencent:"#6fe0d2"};var Mx={openai:"us",anthropic:"us",xai:"us",google:"us",meta:"us",zhipuai:"cn",kimi:"cn",minimax:"cn",alibaba:"cn",deepseek:"cn",xiaomi:"cn",tencent:"cn",volcengine:"cn"},Sx={us:["falcon9","newGlenn","falconHeavy","vulcan"],cn:["cz2f","cz5","cz3b"]},d0=new Set(["xai"]);function f0(i,t,e){let n=[...i].sort((s,r)=>t(r)-t(s));return n.slice(0,3).find(s=>d0.has(e(s)))??n[0]}function Yh(i){let t=new Map;for(let e of i)if(d0.has(e.developerId)&&e.ability!==null){let n=t.get(e.developerId);(!n||e.ability>n.ability)&&t.set(e.developerId,{id:e.id,ability:e.ability})}return new Map([...t.values()].map(e=>[e.id,"falconHeavy"]))}var Sl=i=>{let t=2166136261;for(let e=0;e<i.length;e++)t=Math.imul(t^i.charCodeAt(e),16777619);return t>>>0},wl=(i,t)=>{if(d0.has(i))return"falcon9";let e=Sx[Mx[i]==="cn"?"cn":"us"];return e[(Sl(i)+t)%e.length]},$h=(i,t)=>wl(i,Sl(t));var p0={recorded:[[6.4679370512770085,0],[11.76568659006831,0],[4.314913973539281,2.8864247910996044]],display:[[5.2713686967907645,0],[9.589034570905683,0],[3.516654888434513,2.3524362047461826]]};var wx="lineup-v1",Ti=.815;var Zh=i=>typeof i=="number"&&Number.isFinite(i);function Jh(i,t=Ti,e="trade-off"){if(new Set(i.map(_=>_.id)).size!==i.length)throw Error("duplicate_lineup_model");let n=i.filter(_=>Zh(_.ability)&&Zh(_.cost)&&_.cost>0),s=new Set(n.map(_=>_.id)),r=i.filter(_=>!s.has(_.id)).map(_=>({id:_.id,status:"incomplete",tags:[],dominatedBy:null}));if(n.length<2)return null;let o=(_,S)=>_.cost-S.cost||S.ability-_.ability||(_.id<S.id?-1:_.id>S.id?1:0),a=[...n].sort(o)[0],l=a.cost,c=(_,S)=>_!==S&&_.cost<=S.cost&&_.ability>=S.ability&&(_.cost<S.cost||_.ability>S.ability),d=[];for(let _ of[...n].sort(o))n.some(S=>c(S,_))||d.some(S=>S.cost<_.cost&&S.ability>=_.ability-t)||d.push(_);let h=n.map(_=>{let S=d.includes(_)?void 0:d.filter(A=>A.cost<_.cost&&A.ability>=_.ability-t||A.cost<=_.cost&&A.ability>_.ability).sort(o)[0];return{id:_.id,ability:_.ability,cost:_.cost,costRelative:_.cost/l,tags:[],dominatedBy:S?{id:S.id,kind:Math.abs(S.ability-_.ability)<=t?"equivalent":"weaker"}:null}}),u=h.filter(_=>!_.dominatedBy).sort(o),f=Math.max(...h.map(_=>_.ability)),m=h.filter(_=>_.ability>=f-t).sort(o)[0],y=h.find(_=>_.id===a.id),g=t===1?p0.recorded:p0.display,p=(_,[S,A])=>_.ability-S*_.cost-A*Math.log2(_.cost),M=_=>Math.max(0,...g.flatMap(S=>u.filter(A=>A!==_).map(A=>p(A,S)-p(_,S)))),E=u.map(_=>({row:_,regret:M(_)})).sort((_,S)=>_.regret-S.regret||_.row.cost-S.row.cost||S.row.ability-_.row.ability||_.row.id.localeCompare(S.row.id))[0],x=E?{row:E.row}:null;if(e==="steepest-gain"){let _=null;for(let S of u){if(S===y||S.cost===y.cost)continue;let A=(S.ability-y.ability)/Math.log2(S.cost/y.cost);(!_||A>_.gain)&&(_={row:S,gain:A})}x=_}y.tags.push("cheapest"),m.tags.push("strongest"),x&&x.row.tags.push("best_value");for(let _ of h)_.dominatedBy&&_.tags.push(_.dominatedBy.kind==="equivalent"?"equivalent_costlier":"dominated");return{method:wx,tie:t,baseline:y.id,frontier:u.map(_=>_.id),steps:u.slice(1).map((_,S)=>({from:u[S].id,to:_.id,abilityDelta:_.ability-u[S].ability,costRatio:_.cost/u[S].cost})),members:[...h,...r]}}function Kh(i,t=Ti){let e=new Map(i.map(h=>[h.id,"mid"])),n=i.filter(h=>h.ability!==null&&!h.provisional&&h.cost!==null&&h.cost>0&&h.costBasisId);if(n.length<3||new Set(n.map(h=>h.costBasisId)).size!==1)return e;let s=n.reduce((h,u)=>h+Math.log2(u.cost),0)/n.length,r=n.reduce((h,u)=>h+u.ability,0)/n.length,o=n.reduce((h,u)=>h+(Math.log2(u.cost)-s)**2,0);if(o<1e-10)return e;let a=n.reduce((h,u)=>h+(Math.log2(u.cost)-s)*(u.ability-r),0)/o,l=new Map(n.map(h=>[h.id,h.ability-(r+a*(Math.log2(h.cost)-s))])),c=Math.sqrt([...l.values()].reduce((h,u)=>h+u*u,0)/n.length),d=new Set(Jh(n.map(h=>({id:h.id,ability:h.ability,cost:h.cost})),t)?.frontier??[]);if(c<1e-10)return e;for(let[h,u]of l)e.set(h,u>=.75*c||d.has(h)&&u>=0?"hi":u<=-.75*c?"lo":"mid");return e}var mv=Object.freeze({version:"0.4",centre:34.185,spread:8.15,floor:0}),gv=Object.freeze({version:"0.3",centre:50,spread:10});var El={floor:0,minSpan:30,padAbove:3,padBelow:5,round:10,emptyMax:60,tickStep:10,fineTickStep:5,fineTickSpan:40,bandBelow:4,bandAbove:3,bandMinSpan:14,bandDefault:[44,60],gaugeMin:30,gaugeMax:100,stops:[{at:40,zh:"\u8FD1\u5730\u8F68\u9053",en:"Low Earth orbit"},{at:50,zh:"\u6708\u7403",en:"Moon",body:"moon"},{at:60,zh:"\u706B\u661F",en:"Mars",body:"mars"},{at:70,zh:"\u6728\u661F",en:"Jupiter",body:"jupiter"},{at:80,zh:"\u571F\u661F",en:"Saturn",body:"saturn"},{at:90,zh:"\u65E5\u7403\u5C42\u9876",en:"Heliopause"},{at:100,zh:"\u661F\u8FB0\u5927\u6D77",en:"The stars",final:!0}]};function m0(i,t=El,e){let n=t.bandDefault[0],s=t.bandDefault[1];return i.length&&(n=Math.floor(Math.min(...i))-t.bandBelow,s=Math.max(Math.ceil(Math.max(...i))+t.bandAbove,n+t.bandMinSpan)),e?.min!=null&&(n=e.min),e?.max!=null&&(s=e.max),{min:n,max:s}}var Tx={openai:"us",anthropic:"us",xai:"us",meta:"us",google:"us",zhipuai:"cn",alibaba:"cn",kimi:"cn",deepseek:"cn",xiaomi:"cn",minimax:"cn",tencent:"cn"};function jh(i,t,e,n,s=Ti){let r=i.map(a=>{let l=t(a),c=e?.models.find(u=>u.id===a.id)?.efforts.find(u=>u.effort===l?.effort),d=c?.indexMetrics?.speedDiagnostics??n?.[a.id]?.[l?.effort??""],h=!!l&&!l.timeEstimated&&(c?.indexMetrics?.outputThroughput?.status??n?.[a.id]?.[l?.effort??""]?.throughputStatus)==="available"&&d?.reason===null&&d.taskTimeQuantile!==null&&d.taskTimeQuantile<=.25&&d.throughputQuantile!==null&&d.throughputQuantile>=2/3;return{id:a.id,name:a.name,developerId:a.developerId,colour:qh[a.developerId]??"#b8b0a8",ability:l?.ability??null,provisional:!!l?.provisional,cost:l?.cost??null,costBasisId:l?.costBasisId??null,time:l?.time??null,estimated:!!l?.timeEstimated,effort:l?.label??"\u2014",recommended:l?.effort===a.recommended,racer:h,style:Tx[a.developerId]??"generic",fuel:"mid"}});for(let[a,l]of Yh(r))Object.assign(r.find(c=>c.id===a),{shape:l});let o=Kh(r,s);return r.map(a=>({...a,fuel:o.get(a.id)??"mid"}))}function g0(i,t,e,n){return{x:t.x+i.dx+(i.dx+i.w/2<0?i.w-e:0),y:t.y+i.dy,w:e,h:n}}function Ax(i,t,e){let n=1/0,s=Math.max(1,Math.ceil(Math.hypot(t.x-i.x,t.y-i.y)));for(let r=0;r<=s;r++){let o=i.x+(t.x-i.x)*r/s,a=i.y+(t.y-i.y)*r/s;n=Math.min(n,Math.hypot(Math.max(e.x-o,o-e.x-e.w,0),Math.max(e.y-a,a-e.y-e.h,0)))}return n}var ed=30,Rx=3,Tl=(i,t)=>Math.hypot(Math.max(t.x-i.x-i.w,i.x-t.x-t.w,0),Math.max(t.y-i.y-i.h,i.y-t.y-t.h,0)),Cx=6;function nd(i,t,e,n,s,r=0){let o=Tl(i,t);return o<=ed-r&&n.every(a=>Tl(i,a)>=o+Cx+r)?"beside":Al(i,t,e,s,-1)}function Al(i,t,e,n,s=ed,r=Rx){if(Tl(i,t)<=s)return null;let o=i.x+i.w/2<t.nx,a={x:o?i.x+i.w:i.x,y:i.y+i.h/2},l=u=>({from:a,to:{x:t.nx+(o?-1:1)*(u?t.w*.3:4),y:t.ny+t.h*u},at:u}),c=u=>Math.min(...e.map(f=>Ax(a,l(u).to,f)));if(n!==void 0&&c(n)>=Math.max(r-1,.5))return l(n);if(c(0)>=r)return l(0);let[d,h]=[.25,.4,.55,.7,.85,.95].map(u=>[u,c(u)]).reduce((u,f)=>f[1]>u[1]?f:u);return h>=r?l(d):null}var Ix=12,Px=48,Qh=i=>({x:i.x,y:i.y,w:i.w,h:i.h*1.4});function Lx(i,t,e=0){return t.standing.every(n=>{let s=n.score-t.score;return Math.abs(s)<=Ti||Math.max(n.x-i.x-i.w,i.x-n.x-n.w)>=Math.min(i.w,n.w)?!0:s>0?i.y>=n.y-e:i.y<=n.y+e})}function x0(i,t,e,n,s,r){let{w:o,h:a}=i,l=Qh(t),c=e.map(Qh),d=[...n,...c],h=[];for(let m of[1,-1])for(let y of[8,24,44]){let g=m>0?t.x+t.w+y:t.x-y-o;y===8&&(g=m>0?Math.max(g-4,Math.min(g,Math.floor(s.right-o))):Math.min(g+4,Math.max(g,Math.ceil(s.left))));for(let p=-8;p<=8;p++)h.push({x:g,y:t.ny-a/2+p*9,near:y+Math.abs(p*9)*.6})}for(let m of[8,22,36])for(let y of[t.nx-o/2,t.nx+14-o,t.nx-14])h.push({x:y,y:t.y-m-a,near:m+Math.abs(y+o/2-t.nx)*.3});let u=null,f=1/0;for(let{x:m,y,near:g}of h){let p={x:m,y,w:o,h:a};if(g>=f||m<s.left||m+o>s.right||y<s.top||y+a>s.bottom||Tl(p,t)>Px||td(p,l,4)||d.some(x=>td(p,x,Ix))||r&&!Lx(p,r))continue;let M=nd(p,t,d,c);if(!M)continue;let E=g+(M==="beside"?0:30);E<f&&(f=E,u={x:m,y,at:M==="beside"?null:M.at})}return u}var td=(i,t,e=0)=>i.x<t.x+t.w+e&&t.x<i.x+i.w+e&&i.y<t.y+t.h+e&&t.y<i.y+i.h+e;var Ys={name:"CopyShader",uniforms:{tDiffuse:{value:null},opacity:{value:1}},vertexShader:`

		varying vec2 vUv;

		void main() {

			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,fragmentShader:`

		uniform float opacity;

		uniform sampler2D tDiffuse;

		varying vec2 vUv;

		void main() {

			vec4 texel = texture2D( tDiffuse, vUv );
			gl_FragColor = opacity * texel;


		}`};var Rl=class{constructor(){this.isPass=!0,this.enabled=!0,this.needsSwap=!0,this.clear=!1,this.renderToScreen=!1}setSize(){}render(){console.error("THREE.Pass: .render() must be implemented in derived pass.")}dispose(){}},Dx=new kn(-1,1,1,-1,0,1),y0=class extends fe{constructor(){super(),this.setAttribute("position",new jt([-1,3,0,-1,-1,0,3,-1,0],3)),this.setAttribute("uv",new jt([0,2,0,0,2,0],2))}},Ux=new y0,Gi=class{constructor(t){this._mesh=new se(Ux,t)}dispose(){this._mesh.geometry.dispose()}render(t){t.render(this._mesh,Dx)}get material(){return this._mesh.material}set material(t){this._mesh.material=t}};var id={name:"LuminosityHighPassShader",uniforms:{tDiffuse:{value:null},luminosityThreshold:{value:1},smoothWidth:{value:1},defaultColor:{value:new Xt(0)},defaultOpacity:{value:0}},vertexShader:`

		varying vec2 vUv;

		void main() {

			vUv = uv;

			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,fragmentShader:`

		uniform sampler2D tDiffuse;
		uniform vec3 defaultColor;
		uniform float defaultOpacity;
		uniform float luminosityThreshold;
		uniform float smoothWidth;

		varying vec2 vUv;

		void main() {

			vec4 texel = texture2D( tDiffuse, vUv );

			float v = luminance( texel.xyz );

			vec4 outputColor = vec4( defaultColor.rgb, defaultOpacity );

			float alpha = smoothstep( luminosityThreshold, luminosityThreshold + smoothWidth, v );

			gl_FragColor = mix( outputColor, texel, alpha );

		}`};var $s=class i extends Rl{constructor(t,e=1,n,s){super(),this.strength=e,this.radius=n,this.threshold=s,this.resolution=t!==void 0?new at(t.x,t.y):new at(256,256),this.clearColor=new Xt(0,0,0),this.needsSwap=!1,this.renderTargetsHorizontal=[],this.renderTargetsVertical=[],this.nMips=5;let r=Math.round(this.resolution.x/2),o=Math.round(this.resolution.y/2);this.renderTargetBright=new Te(r,o,{type:Be,depthBuffer:!1}),this.renderTargetBright.texture.name="UnrealBloomPass.bright",this.renderTargetBright.texture.generateMipmaps=!1;for(let d=0;d<this.nMips;d++){let h=new Te(r,o,{type:Be,depthBuffer:!1});h.texture.name="UnrealBloomPass.h"+d,h.texture.generateMipmaps=!1,this.renderTargetsHorizontal.push(h);let u=new Te(r,o,{type:Be,depthBuffer:!1});u.texture.name="UnrealBloomPass.v"+d,u.texture.generateMipmaps=!1,this.renderTargetsVertical.push(u),r=Math.round(r/2),o=Math.round(o/2)}let a=id;this.highPassUniforms=Ei.clone(a.uniforms),this.highPassUniforms.luminosityThreshold.value=s,this.highPassUniforms.smoothWidth.value=.01,this.materialHighPassFilter=new pe({uniforms:this.highPassUniforms,vertexShader:a.vertexShader,fragmentShader:a.fragmentShader}),this.separableBlurMaterials=[];let l=[6,10,14,18,22];r=Math.round(this.resolution.x/2),o=Math.round(this.resolution.y/2);for(let d=0;d<this.nMips;d++)this.separableBlurMaterials.push(this._getSeparableBlurMaterial(l[d])),this.separableBlurMaterials[d].uniforms.invSize.value=new at(1/r,1/o),r=Math.round(r/2),o=Math.round(o/2);this.compositeMaterial=this._getCompositeMaterial(this.nMips),this.compositeMaterial.uniforms.blurTexture1.value=this.renderTargetsVertical[0].texture,this.compositeMaterial.uniforms.blurTexture2.value=this.renderTargetsVertical[1].texture,this.compositeMaterial.uniforms.blurTexture3.value=this.renderTargetsVertical[2].texture,this.compositeMaterial.uniforms.blurTexture4.value=this.renderTargetsVertical[3].texture,this.compositeMaterial.uniforms.blurTexture5.value=this.renderTargetsVertical[4].texture,this.compositeMaterial.uniforms.bloomStrength.value=e,this.compositeMaterial.uniforms.bloomRadius.value=.1;let c=[1,.8,.6,.4,.2];this.compositeMaterial.uniforms.bloomFactors.value=c,this.bloomTintColors=[new I(1,1,1),new I(1,1,1),new I(1,1,1),new I(1,1,1),new I(1,1,1)],this.compositeMaterial.uniforms.bloomTintColors.value=this.bloomTintColors,this.copyUniforms=Ei.clone(Ys.uniforms),this.blendMaterial=new pe({uniforms:this.copyUniforms,vertexShader:Ys.vertexShader,fragmentShader:Ys.fragmentShader,premultipliedAlpha:!0,blending:bn,depthTest:!1,depthWrite:!1,transparent:!0}),this._oldClearColor=new Xt,this._oldClearAlpha=1,this._basic=new Fe,this._fsQuad=new Gi(null)}dispose(){for(let t=0;t<this.renderTargetsHorizontal.length;t++)this.renderTargetsHorizontal[t].dispose();for(let t=0;t<this.renderTargetsVertical.length;t++)this.renderTargetsVertical[t].dispose();this.renderTargetBright.dispose();for(let t=0;t<this.separableBlurMaterials.length;t++)this.separableBlurMaterials[t].dispose();this.compositeMaterial.dispose(),this.blendMaterial.dispose(),this._basic.dispose(),this._fsQuad.dispose()}setSize(t,e){let n=Math.round(t/2),s=Math.round(e/2);this.renderTargetBright.setSize(n,s);for(let r=0;r<this.nMips;r++)this.renderTargetsHorizontal[r].setSize(n,s),this.renderTargetsVertical[r].setSize(n,s),this.separableBlurMaterials[r].uniforms.invSize.value=new at(1/n,1/s),n=Math.round(n/2),s=Math.round(s/2)}render(t,e,n,s,r){t.getClearColor(this._oldClearColor),this._oldClearAlpha=t.getClearAlpha();let o=t.autoClear;t.autoClear=!1,t.setClearColor(this.clearColor,0),r&&t.state.buffers.stencil.setTest(!1),this.renderToScreen&&(this._fsQuad.material=this._basic,this._basic.map=n.texture,t.setRenderTarget(null),t.clear(),this._fsQuad.render(t)),this.highPassUniforms.tDiffuse.value=n.texture,this.highPassUniforms.luminosityThreshold.value=this.threshold,this._fsQuad.material=this.materialHighPassFilter,t.setRenderTarget(this.renderTargetBright),t.clear(),this._fsQuad.render(t);let a=this.renderTargetBright;for(let l=0;l<this.nMips;l++)this._fsQuad.material=this.separableBlurMaterials[l],this.separableBlurMaterials[l].uniforms.colorTexture.value=a.texture,this.separableBlurMaterials[l].uniforms.direction.value=i.BlurDirectionX,t.setRenderTarget(this.renderTargetsHorizontal[l]),t.clear(),this._fsQuad.render(t),this.separableBlurMaterials[l].uniforms.colorTexture.value=this.renderTargetsHorizontal[l].texture,this.separableBlurMaterials[l].uniforms.direction.value=i.BlurDirectionY,t.setRenderTarget(this.renderTargetsVertical[l]),t.clear(),this._fsQuad.render(t),a=this.renderTargetsVertical[l];this._fsQuad.material=this.compositeMaterial,this.compositeMaterial.uniforms.bloomStrength.value=this.strength,this.compositeMaterial.uniforms.bloomRadius.value=this.radius,this.compositeMaterial.uniforms.bloomTintColors.value=this.bloomTintColors,t.setRenderTarget(this.renderTargetsHorizontal[0]),t.clear(),this._fsQuad.render(t),this._fsQuad.material=this.blendMaterial,this.copyUniforms.tDiffuse.value=this.renderTargetsHorizontal[0].texture,r&&t.state.buffers.stencil.setTest(!0),this.renderToScreen?(t.setRenderTarget(null),this._fsQuad.render(t)):(t.setRenderTarget(n),this._fsQuad.render(t)),t.setClearColor(this._oldClearColor,this._oldClearAlpha),t.autoClear=o}_getSeparableBlurMaterial(t){let e=[],n=t/3;for(let o=0;o<t;o++)e.push(.39894*Math.exp(-.5*o*o/(n*n))/n);let s=[],r=[];for(let o=1;o<t;o+=2){let a=e[o],l=o+1<t?e[o+1]:0,c=a+l;s.push((o*a+(o+1)*l)/c),r.push(c)}return new pe({defines:{KERNEL_PAIRS:s.length},uniforms:{colorTexture:{value:null},invSize:{value:new at(.5,.5)},direction:{value:new at(.5,.5)},centerWeight:{value:e[0]},gaussianOffsets:{value:s},gaussianWeights:{value:r}},vertexShader:`

				varying vec2 vUv;

				void main() {

					vUv = uv;
					gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

				}`,fragmentShader:`

				#include <common>

				varying vec2 vUv;

				uniform sampler2D colorTexture;
				uniform vec2 invSize;
				uniform vec2 direction;
				uniform float centerWeight;
				uniform float gaussianOffsets[KERNEL_PAIRS];
				uniform float gaussianWeights[KERNEL_PAIRS];

				void main() {

					vec3 diffuseSum = texture2D( colorTexture, vUv ).rgb * centerWeight;

					for ( int i = 0; i < KERNEL_PAIRS; i ++ ) {

						vec2 uvOffset = direction * invSize * gaussianOffsets[ i ];
						vec3 sample1 = texture2D( colorTexture, vUv + uvOffset ).rgb;
						vec3 sample2 = texture2D( colorTexture, vUv - uvOffset ).rgb;
						diffuseSum += ( sample1 + sample2 ) * gaussianWeights[ i ];

					}

					gl_FragColor = vec4( diffuseSum, 1.0 );

				}`})}_getCompositeMaterial(t){return new pe({defines:{NUM_MIPS:t},uniforms:{blurTexture1:{value:null},blurTexture2:{value:null},blurTexture3:{value:null},blurTexture4:{value:null},blurTexture5:{value:null},bloomStrength:{value:1},bloomFactors:{value:null},bloomTintColors:{value:null},bloomRadius:{value:0}},vertexShader:`

				varying vec2 vUv;

				void main() {

					vUv = uv;
					gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

				}`,fragmentShader:`

				varying vec2 vUv;

				uniform sampler2D blurTexture1;
				uniform sampler2D blurTexture2;
				uniform sampler2D blurTexture3;
				uniform sampler2D blurTexture4;
				uniform sampler2D blurTexture5;
				uniform float bloomStrength;
				uniform float bloomRadius;
				uniform float bloomFactors[NUM_MIPS];
				uniform vec3 bloomTintColors[NUM_MIPS];

				float lerpBloomFactor( const in float factor ) {

					float mirrorFactor = 1.2 - factor;
					return mix( factor, mirrorFactor, bloomRadius );

				}

				void main() {

					// 3.0 for backwards compatibility with previous alpha-based intensity
					vec3 bloom = 3.0 * bloomStrength * (
						lerpBloomFactor( bloomFactors[ 0 ] ) * bloomTintColors[ 0 ] * texture2D( blurTexture1, vUv ).rgb +
						lerpBloomFactor( bloomFactors[ 1 ] ) * bloomTintColors[ 1 ] * texture2D( blurTexture2, vUv ).rgb +
						lerpBloomFactor( bloomFactors[ 2 ] ) * bloomTintColors[ 2 ] * texture2D( blurTexture3, vUv ).rgb +
						lerpBloomFactor( bloomFactors[ 3 ] ) * bloomTintColors[ 3 ] * texture2D( blurTexture4, vUv ).rgb +
						lerpBloomFactor( bloomFactors[ 4 ] ) * bloomTintColors[ 4 ] * texture2D( blurTexture5, vUv ).rgb
					);

					float bloomAlpha = max( bloom.r, max( bloom.g, bloom.b ) );
					gl_FragColor = vec4( bloom, bloomAlpha );

				}`})}};$s.BlurDirectionX=new at(1,0);$s.BlurDirectionY=new at(0,1);function _0(i,t,e,n=40){let s=o=>o.x*Math.cos(e)-o.z*Math.sin(e),r=new Map(i.map(o=>[o,o.tgt.x]));for(let o=0;o<n;o++)for(let a=0;a<i.length;a++)for(let l=a+1;l<i.length;l++){let c=i[a],d=i[l],h=s(d.tgt)-s(c.tgt),u=(d.tgt.y-c.tgt.y)*.3,f=Math.hypot(h,u);if(f<t){let m=r.get(d)-r.get(c),y=(t-f)/2,g=m!==0?Math.sign(m):h>=0?1:-1;c.tgt.x-=y*g,d.tgt.x+=y*g,c.nudge-=y*g,d.nudge+=y*g}}}var Tn=i=>i,Nx={openai:Tn({colour:"#ececec",base:"#f3f3f1",ink:"#111214",cap:"#111214",trim:["#111214"],pattern:"lattice",glyph:"openai-white.svg"}),anthropic:Tn({colour:"#d97757",base:"#f0eee6",ink:"#d97757",cap:"#d97757",trim:["#191919"],pattern:"split",glyph:"claude.svg"}),alibaba:Tn({colour:"#ff6a00",base:"#ff6a00",ink:"#ffffff",cap:"#ffffff",trim:["#6950ef"],pattern:"diagonal",glyph:"alibaba.svg"}),xiaomi:Tn({colour:"#ff6900",base:"#ffffff",ink:"#ff6900",cap:"#ff6900",trim:["#ff6900","#ffffff"],pattern:"rings",glyph:"xiaomi.svg"}),google:Tn({colour:"#4285f4",base:"#ffffff",ink:"#4285f4",inks:["#4285f4","#ea4335","#fbbc05","#34a853"],cap:"#4285f4",trim:["#4285f4","#ea4335","#fbbc05","#34a853"],pattern:"lattice",glyph:"gemini.svg"}),kimi:Tn({colour:"#007cff",base:"#007cff",ink:"#ffffff",cap:"#121212",trim:["#121212"],pattern:"rings",glyph:"kimi-white.svg"}),minimax:Tn({colour:"#e73562",base:"#e73562",ink:"#ffffff",cap:"#ffffff",trim:["#ffffff"],pattern:"rings",glyph:"minimax.svg"}),zhipuai:Tn({colour:"#b9c2cc",base:"#1a1d21",ink:"#ffffff",cap:"#ffffff",trim:["#ffffff","#1a1d21"],pattern:"lattice",glyph:"zai-white.svg"}),xai:Tn({colour:"#8f96a0",base:"#0b0b0c",ink:"#f2f2f2",cap:"#0b0b0c",trim:["#f2f2f2"],pattern:"diagonal",glyph:"x-white.svg"}),meta:Tn({colour:"#0467df",base:"#ffffff",ink:"#0467df",cap:"#0467df",trim:["#0467df"],pattern:"diagonal",glyph:"meta.svg"}),deepseek:Tn({colour:"#4d6bfe",base:"#4d6bfe",ink:"#ffffff",cap:"#ffffff",trim:["#ffffff"],pattern:"diagonal",glyph:"deepseek.svg"})};function Zs(i,t="#b8b0a8"){return Nx[i]??{colour:t,base:t,ink:"#ffffff",cap:"#ffffff",trim:["#ffffff"],pattern:"rings",glyph:null}}function v0(i,t={}){let e=t.studio??null,n={},s=U=>n[U]||"#b8b0a8",r={openai:"OpenAI",anthropic:"Anthropic",zhipuai:"ZHIPU",xai:"xAI",alibaba:"Qwen",deepseek:"DeepSeek",kimi:"Kimi",minimax:"MiniMax",xiaomi:"Xiaomi",tencent:"Tencent",google:"Google",meta:"Meta"},o=t.assetBase??"./",a={logos:Object.fromEntries(Object.entries({openai:"openai-white.svg",anthropic:"claude-rounded.svg",zhipuai:"zhipu.svg",xai:"x-white.svg",alibaba:"qwen.svg",deepseek:"deepseek.svg",kimi:"kimi-white.svg",minimax:"minimax.svg",google:"gemini.svg",xiaomi:"xiaomi.svg",meta:null}).filter(([,U])=>U).map(([U,st])=>[U,`${o}brands/${st}`]))},l="varying vec2 vUv; varying float vR; void main(){ vUv=uv; vR=abs(dot(normalize(normalMatrix*normal),vec3(0.,0.,1.))); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }",c="uniform float t; uniform float k; uniform vec3 c0; uniform vec3 c1; varying vec2 vUv; varying float vR; void main(){ float a=vUv.y; float fl=.82+.18*sin(t*38.+a*22.)+.08*sin(t*61.+vUv.x*40.); float dia=.85+.15*sin(a*26.-t*20.); float alpha=pow(1.-a,1.5)*fl*dia*k*(.35+.65*pow(vR,1.2)); vec3 col=mix(c0,c1,smoothstep(0.,.55,a)); gl_FragColor=vec4(col*alpha*1.7,alpha); }",d="uniform float t; uniform float k; uniform vec3 gc; uniform vec3 sc; uniform float sm; varying vec2 vUv; varying float vR; void main(){ float y=vUv.y; float n=.75+.25*sin(t*3.+y*30.+vUv.x*20.); float glow=pow(y,3.)*.7; float smoke=pow(y,1.2)*(1.-y)*sm*n; vec3 col=gc*glow+sc*smoke; float a=(glow+smoke)*k*pow(vR,1.4); gl_FragColor=vec4(col*a,a); }",h="uniform float t; uniform float k; varying vec2 vUv; varying float vR; float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); } float nz(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); } void main(){ float y=vUv.y; vec2 p=vec2(vUv.x*6.,y*5.+t*1.6); float n=nz(p)*.6+nz(p*2.3)*.4; float a=smoothstep(.2,.75,y)*(1.-smoothstep(.92,1.,y))*smoothstep(.3,.72,n)*k*pow(vR,.6)*.85; vec3 c=mix(vec3(.30,.27,.25),vec3(.62,.36,.2),smoothstep(.55,1.,y)); gl_FragColor=vec4(c*(.75+.25*n),a); }",u={hi:{o:["#8cc8ff","#1d5cff"],i:["#e2f1ff","#4f9dff"],light:"#7fb6ff",gc:[.45,.7,1],sc:[.55,.65,.85],sm:.35,soot:!1,label:"\u9AD8\u6548 \xB7 \u84DD\u7130",tip:"\u540C\u6837\u7684\u6210\u672C\u80FD\u529B\u660E\u663E\u66F4\u9AD8\uFF0C\u6216\u6CA1\u6709\u4EFB\u4F55\u6A21\u578B\u6BD4\u5B83\u53C8\u4FBF\u5B9C\u53C8\u5F3A"},mid:{o:["#ffd9a0","#ff5a24"],i:["#ffffff","#8fd0ff"],light:"#ffa060",gc:[1,.55,.25],sc:[.6,.66,.8],sm:.5,soot:!1,label:"\u6807\u51C6",tip:"\u80FD\u529B\u4E0E\u6210\u672C\u5927\u81F4\u5728\u8D8B\u52BF\u7EBF\u4E0A"},lo:{o:["#ff9446","#9a2406"],i:["#ffcf90","#e0601c"],light:"#ff7a3a",gc:[.9,.38,.12],sc:[.28,.24,.22],sm:.75,soot:!0,label:"\u4F4E\u6548 \xB7 \u9ED1\u70DF",tip:"\u540C\u6837\u7684\u6210\u672C\uFF0C\u80FD\u529B\u660E\u663E\u4F4E\u4E8E\u8D8B\u52BF\u7EBF"}},f=new Map,m=new Map;function y(U){return f.has(U)||f.set(U,new Promise(st=>{let ot=new Image;ot.onload=()=>st(ot),ot.onerror=()=>st(null),ot.src=U.includes("/")?U:`${o}brands/${U}`})),f.get(U)}function g(U,st){let ot=`${U.src}|${st}`;if(!m.has(ot)){let lt=document.createElement("canvas");lt.width=lt.height=128;let It=lt.getContext("2d");It.drawImage(U,0,0,128,128),It.globalCompositeOperation="source-in",It.fillStyle=st,It.fillRect(0,0,128,128),m.set(ot,lt)}return m.get(ot)}let p=-1.24,M=1.6,E=(M-p)/120,x=typeof innerWidth=="number"&&innerWidth<600,_=x?256:512,S={openai:"#f3f3f1",xai:"#2e3238",zhipuai:"#b9c2cc"},A={alibaba:"qwen.svg",xiaomi:"xiaomi-mi.svg"},b={xiaomi:["#ff8a33","#ff6900","#e65c00"]},T={xiaomi:.8},C=i??(e?(e.mapping=Bs,e):null),N=new zr,F=new Map,z=(U,st)=>(F.has(U)||F.set(U,new Promise(ot=>N.load(U,lt=>{lt.colorSpace=st?we:En,lt.anisotropy=4,lt.userData.shared=!0,ot(lt)},void 0,()=>ot(null)))),F.get(U)),L=new Map;function V(U,st,ot){let lt=`${ot}|${U}|${st}`;return L.has(lt)||L.set(lt,(async()=>{let It=Vh(ot);if(!It)return null;let bt=Zs(U,st),q=bt.glyph?await y(bt.glyph):null,Y=U==="xai"?S.xai:bt.base,ct=It.top-It.cut,mt=ct>.2,et=x?256:512,_t=et/2,Ht=document.createElement("canvas");Ht.width=et,Ht.height=_t;let G=Ht.getContext("2d"),it=Gt=>_t*(1-Gt),ut=Gt=>It.cut+Gt*ct,ht=mt?{lattice:[.17,.43,.69],diagonal:[.17,.43,.69],rings:[.25,.58],split:[.22,.62]}[bt.pattern]:[.4],dt=Math.max(...ht.map(Gt=>It.r(ut(Gt)))),At=.46,St=.8,Ft=ht.length>1?(ht[1]-ht[0])*ct:ct,Vt=Math.min(.085,Ft*(mt?.62:.5));if(G.fillStyle=Y,G.fillRect(0,0,et,_t),mt&&bt.pattern==="split"&&(G.fillStyle=bt.ink,G.fillRect(0,0,et,it(At))),mt&&bt.pattern==="rings"){let Gt=Math.max(1,.014/ct*_t);for(let qt of ht)for(let R of[-.12,.12])G.fillStyle=bt.ink,G.fillRect(0,it(qt+R)-Gt/2,et,Gt)}if(mt&&bt.pattern==="diagonal"){G.save(),G.strokeStyle=bt.ink,G.globalAlpha=.35,G.lineWidth=et/170;for(let Gt=-et;Gt<et*2;Gt+=et/6)G.beginPath(),G.moveTo(Gt,it(.08)),G.lineTo(Gt+et*.55,it(St)),G.stroke();G.restore()}if(q&&ht.forEach((Gt,qt)=>{let R=It.r(ut(Gt)),v=Math.max(.25,R/dt),P=bt.pattern==="rings",H=Vt*(P?.85:1),K=Math.max(3,Math.round((P?8:5)*v)),ft=et/K,gt=H/(2*Math.PI*R)*et,Q=H/ct*_t,tt=bt.pattern==="diagonal"?qt*ft/2:qt%2?ft/2:0;for(let yt=-1;yt<=K;yt++){let Ut=bt.pattern==="split"&&Gt>At?Y:bt.inks?bt.inks[((yt+qt)%bt.inks.length+bt.inks.length)%bt.inks.length]:bt.ink;G.save(),G.translate(yt*ft+tt,it(Gt)),G.scale(gt/Q,1),bt.pattern==="diagonal"&&G.rotate(-.45),G.drawImage(g(q,Ut),-Q/2,-Q/2,Q,Q),G.restore()}}),G.fillStyle=bt.cap,G.fillRect(0,0,et,it(St)),mt){let Gt=[...bt.trim,...bt.trim];Gt.forEach((qt,R)=>{G.fillStyle=qt,G.fillRect(R*et/Gt.length,it(.055),et/Gt.length+1,_t*.055+1)})}let D=new dn(Ht);return D.colorSpace=we,D.wrapS=pi,D.anisotropy=4,D.userData.shared=!0,D})()),L.get(lt)}let $=new Map;function J(U,st){let ot=`${U}|${st}`;if(!$.has(ot)){let It=document.createElement("canvas");It.width=It.height=256;let bt=new dn(It);bt.colorSpace=we,bt.anisotropy=4,bt.userData.shared=!0;let q=ct=>{let mt=It.getContext("2d"),et=256/2,_t=256/2-1;mt.clearRect(0,0,256,256);let Ht=mt.createRadialGradient(et-_t*.3,et-_t*.35,_t*.05,et,et,_t),G=b[U];if(Ht.addColorStop(0,G?.[0]??"#2c3443"),Ht.addColorStop(.6,G?.[1]??"#11151d"),Ht.addColorStop(1,G?.[2]??"#07090d"),mt.beginPath(),mt.arc(et,et,_t,0,Math.PI*2),mt.fillStyle=Ht,mt.fill(),mt.save(),mt.clip(),mt.beginPath(),mt.ellipse(et-_t*.12,et-_t*.58,_t*.7,_t*.3,-.25,0,7),mt.fillStyle="rgba(255,255,255,.08)",mt.fill(),mt.restore(),mt.beginPath(),mt.arc(et,et,256*.47,0,Math.PI*2),mt.strokeStyle=st,mt.lineWidth=256*.045,mt.stroke(),ct){let it=194.56*(T[U]??1);mt.drawImage(g(ct,"#ffffff"),et-it/2,et-it/2,it,it)}else mt.fillStyle="#ffffff",mt.font=`800 ${Math.round(256*.5)}px 'Manrope', sans-serif`,mt.textAlign="center",mt.textBaseline="middle",mt.fillText((r[U]??U)[0]??"?",et,et+256*.03);bt.needsUpdate=!0};q(null);let Y=A[U]??Zs(U).glyph??a.logos[U];Y&&y(Y).then(ct=>ct&&q(ct)),$.set(ot,bt)}return $.get(ot)}let rt=t.lodDistance??7;function k(U,st,ot,lt,It,bt,q){let Y=qs(U,x),ct=U==="heavy",mt=Zs(st,ot).colour,et=ct?null:S[st]??mt,_t=new Ce;_t.rotation.y=.4*Math.PI;let Ht=new _r;_t.add(Ht);let G=new zn({map:J(st,mt),transparent:!0,alphaTest:.5,roughness:.32,metalness:.15,envMap:C,envMapIntensity:.8,polygonOffset:!0,polygonOffsetFactor:-2}),it=new zn({color:ct?"#9a9590":"#6d6a66",metalness:.9,roughness:.38,side:qe,transparent:!0,forceSinglePass:!0,envMap:C,envMapIntensity:1.2});lt.push(G,it);let ut=Hh(U);ut.userData.shared=!0;let ht=Y.levels.map((dt,At)=>{dt.hull.userData.shared=!0,dt.bells&&(dt.bells.userData.shared=!0);let St=Gh(U,{near:At===0&&!x,envMap:C,head:et,band:mt});Object.defineProperty(St,"transparent",{get(){return this.opacity<.999},set(){},configurable:!0}),St.forceSinglePass=!0,lt.push(St);let Ft=new Ce,Vt=new se(dt.hull,St);return Vt.visible=!1,Ft.add(Vt,new se(ut,G)),dt.bells&&Ft.add(new se(dt.bells,it)),Ht.addLevel(Ft,At===0?0:rt),{mat:St,body:Vt}});Promise.all([z(Wh(o,U,_),!0),z(Xh(o,U),!1)]).then(([dt,At])=>{if(dt)for(let{mat:St,body:Ft}of ht)St.map=dt,St.isMeshPhysicalMaterial?(St.metalnessMap=St.roughnessMap=At,ct||(St.bumpMap=dt)):(St.metalness=ct?.75:.04,St.roughness=ct?.36:.42),St.needsUpdate=!0,Ft.visible=!0}),et&&t.headPattern!==!1&&V(st,mt,U).then(dt=>{if(dt)for(let{mat:At}of ht){let St=At.userData.livery;St.uPat.value=dt,St.uPatOn.value=1}});for(let dt of Y.nozzles){let At=bt(dt.r*.95,.6+dt.r*2,It("#ffd9a0","#ff5a24"));At.position.x=dt.x,At.position.z=dt.z,_t.add(At),q.push(At)}return _t.userData.span=Y.span,_t}function Z(U){let st=s(U.dev),ot=new Ce,lt=[],It=xt=>(lt.push(xt),xt),bt=zh.includes(U.shape)&&U.shape!=="heavy"?U.shape:wl(U.dev,Sl(U.id)),q=document.createElement("canvas");q.width=q.height=2;let Y=new dn(q),ct=Y,mt=Y,et=It(new zn({map:Y})),_t=(xt,Pt)=>new pe({transparent:!0,depthWrite:!1,blending:bn,uniforms:{t:{value:0},k:{value:1},c0:{value:new Xt(xt)},c1:{value:new Xt(Pt)}},vertexShader:l,fragmentShader:c}),Ht=(xt,Pt,Nt)=>{let Zt=new Sr(xt,Pt,32,1,!0);Zt.rotateX(Math.PI),Zt.translate(0,-Pt/2,0);let O=new se(Zt,Nt);return O.position.y=p+.02,O},G=new Ce;ot.add(G);let it=[],ut=k(bt,U.dev,st,lt,_t,Ht,it);G.add(ut);let ht=ut.userData.span,dt=[G],At=Ht(.26,1.7,_t("#ffd9a0","#ff5a24")),St=Ht(.12,.95,_t("#ffffff","#8fd0ff"));ot.add(At,St);let Ft=new Gr("#ffa060",1.5,6,2);Ft.position.y=-1.7,ot.add(Ft);let Vt=new Ce;Vt.position.y=.15,Vt.visible=!1;let D=new se(new Is(.6,.016,10,160),new Fe({color:"#d99a2b",transparent:!0,opacity:.95}));D.rotation.x=Math.PI/2-.38,Vt.add(D);let Gt=new se(new Cs(.036,16,12),new Fe({color:"#ffd27a"}));Gt.position.set(.6,0,0),D.add(Gt);let qt=new Ce;qt.visible=!1,ot.add(qt);let R=k("heavy",U.dev,st,lt,_t,Ht,[]);qt.add(R);let v=p,P=R.userData.span,H=Vt,K=new Ce;K.visible=!1,ot.add(K);let ft=new ii;ft.moveTo(0,0),ft.lineTo(.34,-.5),ft.lineTo(.36,-.66),ft.lineTo(0,-.46),ft.closePath(),new Dr(ft,{depth:.022,bevelEnabled:!0,bevelThickness:.008,bevelSize:.008,bevelSegments:2}).translate(0,0,-.011);let Q=new Fe({color:"#bfe6ff",transparent:!0,opacity:.6,blending:bn,depthWrite:!1});lt.push(Q);let tt=[];for(let xt=0;xt<7;xt++){let Pt=xt/7*Math.PI*2,Nt=new se(new ni(.006,.006,.9,6),Q.clone());Nt.position.set(Math.cos(Pt)*.48,0,Math.sin(Pt)*.48),Nt.userData.o=xt*.37%1,K.add(Nt),tt.push(Nt)}let yt=it,Ut=new se(new Is(1.15,.03,10,96),new Fe({color:"#ffd37a",transparent:!0})),vt=new se(new Cs(1,8,8),new Fe({visible:!1}));return vt.scale.set(Math.max(.9,ht*2.4),1.6,Math.max(.9,ht*2.4)),vt.position.y=.15,ot.add(vt),{g:ot,shape:bt,span:ht,mats:lt,outer:At,inner:St,light:Ft,ring:Ut,hit:vt,heavy:qt,bOuter:yt,heavyNozzle:v,heavySpan:P,halo:H,stdParts:dt,racer:K,streaks:tt,steel:et,hullMap:Y,boltMap:ct,steelMap:mt}}return{shapeFor:wl,raw(U){n[U.dev]=U.colour;let st=Z({id:U.id,name:U.name,dev:U.dev,shape:U.shape});return st.hit.userData.modelId=U.id,Object.assign(st,{SOOT_F:h,FUEL:u,FLAME_V:l,TRAIL_F:d,NOZZLE_Y:p}),st.fade=ot=>{for(let lt of st.mats)lt.userData.livery?lt.userData.livery.uDim.value=ot:lt.alphaTest>0?lt.color.setScalar(ot):lt.opacity=ot},st},make(U,st,ot=!1){n[U.developerId]=U.colour;let lt=Z({id:U.id,name:U.name,dev:U.developerId,shape:U.shape});lt.hit.userData.modelId=U.id,lt.heavy.visible=st,lt.racer.visible=!st&&U.racer,lt.stdParts.forEach(Y=>Y.visible=!st),lt.halo.visible=!1,lt.steel.map=st?lt.steelMap:U.racer?lt.boltMap:lt.hullMap,lt.steel.metalness=st?.92:.35,lt.steel.roughness=st?.2:.34,U.fuel==="lo"&&(lt.outer.material.fragmentShader=h,lt.outer.material.blending=Hn,lt.outer.material.needsUpdate=!0);let It=u[U.fuel];for(let[Y,ct]of[[lt.outer,It.o],[lt.inner,It.i]])Y.material.uniforms.c0.value.set(ct[0]),Y.material.uniforms.c1.value.set(ct[1]);lt.light.color.set(It.light);let bt=U.cost===0?0:Math.max(.15,Math.min(1,(Math.log10(U.cost??.1)+2.2)/2.8));lt.outer.scale.set(.8+bt*.6,.6+bt*1.2,.8+bt*.6),lt.inner.scale.set(1,.7+bt*.6,1),lt.light.intensity=.6+bt*1.4;let q=new Ce;return lt.g.add(q),ot&&(lt.outer.visible=!1,lt.inner.visible=!1,lt.bOuter.forEach(Y=>Y.visible=!1),lt.light.intensity=0),{root:lt.g,flame:q,tipHeight:1.6,span:st?lt.heavySpan:lt.span,hit:lt.hit,animate(Y){lt.outer.material.uniforms.t.value=lt.inner.material.uniforms.t.value=Y,lt.outer.material.uniforms.k.value=lt.inner.material.uniforms.k.value=ot||U.cost===0?0:1,lt.bOuter.forEach(ct=>{ct.material.uniforms.t.value=Y,ct.material.uniforms.k.value=ot||U.cost===0?0:1}),lt.g.rotation.y=-.2-.4*Math.PI},dispose(){let Y=new Set,ct=new Set,mt=new Set;lt.g.traverse(et=>{et.geometry&&!et.geometry.userData.shared&&Y.add(et.geometry);for(let _t of Array.isArray(et.material)?et.material:et.material?[et.material]:[]){ct.add(_t);for(let Ht of Object.values(_t))Ht?.isTexture&&Ht!==i&&!Ht.userData.shared&&mt.add(Ht)}}),Y.forEach(et=>et.dispose()),ct.forEach(et=>et.dispose()),mt.forEach(et=>et.dispose())}}},dispose(){}}}var b0=i=>i==null?"\u2014":(i<.1?i.toFixed(3):i<1?i.toFixed(2):i.toFixed(1).replace(/\.0$/,""))+"\xD7";function sd(i,t,e){let d=e.min,h=e.max,u=E=>Math.max(1.4,(E-d)/(h-d)*15+4),f,m,y=E=>-9+.8+(Math.log10(E)-f)/(m-f)*(18-1.6),g=E=>E==null?2.3:1.2-E/p*(1.2- -8.5-.6);if(f=Math.log10(Math.min(...i))-.22,m=Math.log10(Math.max(...i))+.22,m-f<1){let E=(f+m)/2;f=E-.5,m=E+.5}let p=Math.max(.6,...t)*1.15;return{X:y,Y:u,Z:g,X0:-9,X1:9,ZF:3.2,ZB:-8.5,costTicks:()=>{let E=[];for(let x=Math.floor(f)-1;x<=Math.ceil(m)+1;x++)for(let _ of[1,3]){let S=_*10**x;Math.log10(S)>=f&&Math.log10(S)<=m&&E.push(S)}return E},tmax:p}}function rd(i){let t=(c,d,h)=>new I(c,d,h),e=c=>c,n=t(-.93,.07,-.36).normalize(),s=t(.5,.55,.68).normalize(),r=new Us("#ffe4c4",2.6);r.position.copy(n).multiplyScalar(50),i.add(r);let o=new Us("#d8e6ff",1.25);o.position.copy(s).multiplyScalar(50),i.add(o),i.add(new kr("#7d9cd6","#0d2a5c",.45));let a=(c,d,h)=>[(Math.atan2(c.z,c.x)/(2*Math.PI)+.5)*d,(1-(Math.asin(c.y)/Math.PI+.5))*h];return(()=>{let h=document.createElement("canvas");h.width=1024,h.height=512;let u=h.getContext("2d"),f=u.createLinearGradient(0,0,0,512);[[0,"#06080f"],[.44,"#121a2c"],[.49,"#5d93d6"],[.5,"#bfe2ff"],[.52,"#2a64b4"],[.6,"#0d2752"],[.8,"#061330"],[1,"#02060f"]].forEach(([g,p])=>f.addColorStop(g,p)),u.fillStyle=f,u.fillRect(0,0,1024,512);let m=(g,p,M,E)=>{let[x,_]=a(g,1024,512);for(let S of[-1024,0,1024]){u.save(),u.translate(x+S,_),u.scale(p,M);let A=u.createRadialGradient(0,0,0,0,0,1);E.forEach(([b,T])=>A.addColorStop(b,T)),u.fillStyle=A,u.beginPath(),u.arc(0,0,1,0,Math.PI*2),u.fill(),u.restore()}};m(s,120,70,[[0,"rgba(235,242,255,1)"],[.55,"rgba(200,220,255,.75)"],[1,"rgba(200,220,255,0)"]]),m(t(.7,.35,-.6).normalize(),40,110,[[0,"rgba(150,195,255,.9)"],[1,"rgba(150,195,255,0)"]]),m(t(-.2,.75,.6).normalize(),220,26,[[0,"rgba(255,255,255,.55)"],[1,"rgba(255,255,255,0)"]]),m(n,70,40,[[0,"rgba(255,250,235,1)"],[.2,"rgba(255,220,170,1)"],[1,"rgba(255,170,90,0)"]]);for(let g=0;g<260;g++){let p=Math.random()*1024,M=512*(.56+Math.random()*.4);u.fillStyle=`rgba(255,${150+Math.random()*60|0},80,${.3+Math.random()*.5})`,u.fillRect(p,M,1.5,1.5)}let y=new dn(h);return y.colorSpace=we,y.wrapS=pi,y.minFilter=Gn,e(y)})()}function od(){let i=o=>o,e=((o,a=128)=>{let l=document.createElement("canvas");l.width=l.height=a;let c=l.getContext("2d"),d=c.createRadialGradient(a/2,a/2,0,a/2,a/2,a/2);o.forEach(([u,f])=>d.addColorStop(u,f)),c.fillStyle=d,c.fillRect(0,0,a,a);let h=new dn(l);return h.colorSpace=we,i(h)})([[0,"rgba(255,255,255,1)"],[.25,"rgba(255,255,255,.45)"],[1,"rgba(255,255,255,0)"]]),n=new ni(.1,.55,1,32,1,!0);n.translate(0,-.5,0);let s=new ni(.2,.7,1,32,1,!0);s.translate(0,-.5,0);function r(o){let a=o.m.fuel??"mid";if(o.fuelKind===a)return;o.fuelKind=a;let l=o.FUEL[a];for(let c of[o.outer,...o.bOuter])c.material.uniforms.c0.value.set(l.o[0]),c.material.uniforms.c1.value.set(l.o[1]);o.inner.material.uniforms.c0.value.set(l.i[0]),o.inner.material.uniforms.c1.value.set(l.i[1]),o.light.color.set(l.light),o.trail.material.uniforms.gc.value.set(...l.gc),o.trail.material.uniforms.sc.value.set(...l.sc),o.trail.material.uniforms.sm.value=l.sm}return{make(o,a){let l=new se(n,new pe({transparent:!0,depthWrite:!1,blending:bn,uniforms:{t:{value:0},k:{value:1},gc:{value:new I(1,.55,.25)},sc:{value:new I(.6,.66,.8)},sm:{value:.5}},vertexShader:o.FLAME_V,fragmentShader:o.TRAIL_F})),c=new se(s,new pe({transparent:!0,depthWrite:!1,uniforms:{t:{value:0},k:{value:0}},vertexShader:o.FLAME_V,fragmentShader:o.SOOT_F})),d=new ws(new Fi({map:e,color:a.colour,blending:bn,depthWrite:!1,transparent:!0,opacity:.3})),h=new ws(new Fi({map:e,color:"#b8c2d2",transparent:!0,depthWrite:!1,opacity:0})),u={...o,m:a,trail:l,soot:c,padGlow:d,smoke:h,pos:null};return r(u),u},pose(o,{ign:a,lift:l,fuel:c,ny:d,len:h,pos:u}){let m=u.y;o.pos=u;let y=l<.5?4*l**3:1-Math.pow(-2*l+2,3)/2,g=a*(1-l),p=a*(1-y);o.trail.material.uniforms.k.value=1*.8*a,o.trail.position.set(o.pos.x,d-.3,o.pos.z),o.trail.scale.set(.5+c*.8,Math.max(.05,Math.min(h-.3,2.6+c*1.2)),.5+c*.8),o.soot.visible=o.fuelKind==="lo",o.soot.position.set(o.pos.x,d-.5,o.pos.z),o.soot.scale.set(.55+c*.5,Math.max(.05,Math.min(h-.5,1.6+c*.9)),.55+c*.5),o.soot.material.uniforms.k.value=1*a,o.padGlow.position.set(o.pos.x,m+.1,o.pos.z),o.padGlow.scale.setScalar(1.4+3.2*p),o.padGlow.material.opacity=1*Math.max(.3*y,.7*p),o.smoke.position.set(o.pos.x,m+.5+l*.8,o.pos.z),o.smoke.scale.setScalar(1.2+2.5*a+4.5*l),o.smoke.material.opacity=.3*p*1,o.smoke.visible=p>0},dispose(){e.dispose(),n.dispose(),s.dispose()}}}function ld(i,t){let e=x=>x.ratio,n=m0(i.map(x=>x.ability)),s=sd(i.map(e),i.map(x=>x.time),n),{X:r,Y:o,Z:a,X0:l,X1:c,ZF:d,ZB:h}=s,u=i.map(x=>({tgt:{x:r(e(x)),y:o(x.ability),z:a(x.time)},nudge:0}));_0(u,t,-Math.PI/12);let f=x=>(x-l)/(c-l),m=x=>(d-x)/(d-h);i.forEach((x,_)=>{let{x:S,y:A,z:b}=u[_].tgt;x.pad={u:f(S),seat:f(r(e(x))),cost:f(r(e(x))),v:m(b),height:A*14}});let y=s.costTicks(),g=[.25,.5,1,2,3].filter(x=>x<=s.tmax),p=[];for(let x=Math.floor(Math.log10(y[0]))-1;x<=Math.ceil(Math.log10(y.at(-1)));x++)for(let _=1;_<10;_++){let S=_*10**x,A=f(r(S));A>0&&A<1&&p.push([A,y.includes(S)])}let M=[],E=s.tmax>3?4:20;for(let x=0;x<=s.tmax*E;x++){let _=x/E;M.push([m(a(_)),g.includes(_)])}return{cost:y.map(x=>[f(r(x)),b0(x)]),time:g.map(x=>[m(a(x)),b0(x)]),grid:{cost:[[0,!0],...p,[1,!0]],time:[[0,!0],...M,[1,!0]]},ability:[20,40,60,80,100,120].filter(x=>x>n.min&&x<n.max).map(x=>[14*o(x),x])}}var Cl=i=>i.rockets.map(t=>{let[e,n]=t.at(0,1.6),s=t.m.span*t.sx*t.k;return{x:e-s,y:n,w:s*2,h:t.at(0,-1.24)[1]-n,nx:e,ny:n}});function cd(i,t){for(let e=0;e<40;e++){let n=i(),s=Cl(n),r=n.rockets.map(a=>a.m),o=n.project(n.grid(1,0))[0]-n.project(n.grid(0,0))[0];r.forEach((a,l)=>r.forEach((c,d)=>{if(a.pad.cost>=c.pad.cost)return;let h=t-(s[d].x-s[l].x-s[l].w);h<.01||(a.pad.seat=Math.max(0,a.pad.seat-h/2/o),c.pad.seat=Math.min(1,c.pad.seat+h/2/o))}))}}var ad=(i,t,e)=>Math.max(t,Math.min(e,i)),Fx=(i,{w:t,h:e},n)=>({x:ad(i.nx-t/2,n.left,n.right-t),y:ad(i.y-8-e,n.top,n.bottom-e),at:null});function M0(i,t){let e=i.project(i.grid(0,0)),n=i.project(i.grid(1,0)),s={left:e[0]+3,right:n[0]-3,top:i.project(i.grid(0,0).setY(Math.max(...i.rockets.map(u=>u.top))+40))[1],bottom:n[1]-4},r=Cl(i),o=i.rockets.map(({m:u})=>u.name+" "+Math.round(u.ability)),a=o.map(u=>({w:Math.ceil([...u].reduce((f,m)=>f+(m>"\u2E7F"?14:8.5),0))+18,h:26})),l=r.map(u=>r.filter(f=>f!==u)),c=(u,f)=>{let m=[];for(let y of u){let g=r[y],p=a[y],M=t?{...g0(t[y],{x:g.nx,y:g.ny},p.w,p.h),at:t[y].at}:x0(p,g,l[y],m.filter(Boolean),s);if(!M&&!f)return y;m[y]={...M??Fx(g,p,s),...p,text:o[y]}}return m},d=r.map((u,f)=>f),h=c(d);for(let u=0;u<r.length&&!Array.isArray(h);u++)d=[h,...d.filter(f=>f!==h)],h=c(d);return Array.isArray(h)||(h=c(d,!0)),i.interactive && separateNames(h, r, s),
h.forEach((u,f)=>{u.at!==null&&(u.tie=Al(u,r[f],[...l[f],...h.filter(m=>m!==u)],u.at,-1))}),{bounds:s,hulls:r,names:h}}function ud(i){let{names:t,hulls:e}=M0(i);return t.map(({x:n,y:s,w:r,at:o},a)=>({dx:n-e[a].nx,dy:s-e[a].ny,w:r,at:o}))}var le={out:3.2,back:1.2,hold:.6,fade:.25,assets:{poll:.03,limit:10},count:{at:[-3,-2,-1],strike:.09,settle:.34,over:.3,view:[.34,.66,1],height:[34,60,96],vent:[.35,.6,1],lamp:[.05,.08,.12],kick:.7,dark:[.42,.74,1],room:[.8,.6,.45]},stand:26,ignite:.016,fire:[[0,0],[.06,2.5],[.2,1.5],[.5,2.3],[1.5,2.2],[2.2,1.7],[3,1]],spill:[[0,0],[.06,.6],[.24,.3],[.55,.34],[1.2,0]],spent:[[0,1],[.25,0]],zoom:[[.1,1],[.58,1.95],[1.25,2.4],[1.9,2.02],[2.95,1.75]],x:[[.1,1137],[.58,716],[1.25,706],[1.9,712],[2.95,752]],y:[[.1,261.5],[.58,506],[.88,545],[1.08,638],[1.35,844],[1.65,904],[1.95,884],[2.25,775],[2.55,694],[2.85,642],[3.1,640]],yaw:[[1.9,0],[2.95,-15]],pitch:[[1.75,0],[2.35,14],[3.1,7]],lens:[[1.75,0],[2.45,1]],distance:2e3,eye:[1300,300],apart:1.9,beside:12,row:376,shake:[[0,0],[.05,8],[.22,4],[.5,8],[.95,3],[1.35,0]],rumble:[[0,0],[.05,1.4],[.5,1.8],[.75,0]],open:[[.6,0],[.95,1]],sides:[.02,.25],shadow:.42,tilt:[[1.72,0],[2.5,1]],body:[[1.3,1],[2,.7],[2.5,.42],[3.2,.2]],veil:{silver:1,black:.875},spread:[[1.72,0],[2.4,1]],rise:[[.48,0],[.74,.1],[1.02,.38],[1.36,.76],[1.95,1]],rank:.022,apex:385,step:3.2,seat:[[1.95,0],[2.95,1]],height:[[0,96],[.5,96],[1.15,118],[1.9,106],[2.95,53]],first:[[0,1.2],[.5,1.2],[1.1,1.5],[1.9,1.5],[2.95,1.18]],near:[[.1,0],[.5,70],[2,70],[2.9,0]],lift:[[.5,0],[1.6,1]],flame:{mouth:.92,swell:.25,sink:.03,beat:.37},shine:.84,pad:[[0,.12],[.06,.6],[.25,.2],[.55,.2],[1.2,.12]],pool:.3,smoke:[[0,0],[.1,.4],[.5,.65],[1.3,.6]],billow:[[0,.4],[.5,1.25],[1.4,1.6]],metal:[[0,.3],[.06,.55],[.25,.35],[.55,.42],[1.2,.3]],vapour:{life:.9,from:.45,to:-1.05,aside:.75,fall:.5,strength:.2},lit:.3,bloom:[[-3,.35],[0,.45],[.06,1.35],[.25,.8],[.5,1],[1.05,.45],[1.8,.5],[2.9,.8]],sky:[[.5,0],[1,90],[1.6,430],[2.9,640]],stars:[[.5,0],[1.1,.75],[1.7,.9],[2.9,.55]],streak:.045,names:[[2.85,0],[3.2,1]],home:{top:168,step:4,names:[[0,1],[.16,0]],zoom:[[0,1.75],[.4,1.6],[1.05,1]],x:[[0,752],[.4,800],[1.05,1137]],y:[[0,640],[.4,570],[1.05,261.5]],yaw:[[0,-15],[.62,0]],pitch:[[0,7],[.2,11],[.68,0]],lens:[[0,1],[.66,0]],tilt:[[.08,1],[.7,0]],body:[[.02,.2],[.5,1]],spread:[[.1,1],[.7,0]],seat:[[.04,1],[.7,0]],height:[[0,53],[.7,58]],fire:[[0,1],[.3,.4],[.72,0]],page:[[.68,0],[1.2,1]],dark:[[.5,1],[1.2,0]],stars:[[0,.55],[.6,0]],open:[[1,1],[1.2,0]],lamps:.95}};var qn=i=>Math.max(0,Math.min(1,i)),ve=(i,t,e)=>i+(t-i)*e;function Wi(i,t,e){let n=qn((e-i)/(t-i));return n*n*(3-2*n)}var Pl=le.out+le.hold,co=le.count.at[0],Ri=le.out,uo=Pl,w0=Pl+le.back,Ai=1440,ri=900,nn={w:456,h:360},ee={x:805,y:30,w:580,h:528,gx:332,gy:231.5,r:17.5},Il=1.6,E0=-1.24,hd=Math.PI/180,dd=new WeakMap;function xe(i,t){let e=i.length;if(t<=i[0][0])return i[0][1];if(t>=i[e-1][0])return i[e-1][1];let n=dd.get(i);if(!n){let h=i.slice(1).map(([u,f],m)=>(f-i[m][1])/(u-i[m][0]));n=i.map((u,f)=>f===0||f===e-1||h[f-1]*h[f]<=0?0:2*h[f-1]*h[f]/(h[f-1]+h[f])),dd.set(i,n)}let s=0;for(;t>i[s+1][0];)s++;let[r,o]=i[s],[a,l]=i[s+1],c=a-r,d=(t-r)/c;return o*(1+2*d)*(1-d)**2+c*n[s]*d*(1-d)**2+l*d*d*(3-2*d)-c*n[s+1]*d*d*(1-d)}var S0=new WeakMap;function fd(i,t){return S0.has(i)||S0.set(i,i.map(([e,n])=>[e,Math.log(n)])),Math.exp(xe(S0.get(i),t))}function Bx(i){let{strike:t,settle:e,over:n}=le.count;return Wi(0,t,i)*(1+n*(1-Wi(t,e,i)))}function yd(i){let t=Math.min(i.w/Ai,i.h/ri),e=(i.w-Ai*t)/2,n=(i.h-ri*t)/2;return{size:i,k:t,x:e,y:n,left:-e/t,top:-n/t,width:i.w/t,height:i.h/t}}function pd(i){let t=Math.min(...i),e=Math.max(...i);return n=>e>t?(n-t)/(e-t):.5}var md=i=>Number(i.toFixed(1)),gd=Il-E0,xd={x:12.5,y:38.5};function Ox(i,t){let e=jh(i.map(l=>({id:l.id,name:l.name,developerId:l.maker,recommended:l.effort})),l=>{let c=i.find(d=>d.id===l.id);return{effort:c.effort,label:c.effort,ability:c.ability,cost:c.cost,costBasisId:"cost",time:c.time}}),n=i.filter(l=>l.flies),s=f0(n,l=>l.ability,l=>l.maker),r=pd([...n.map(l=>Math.log2(l.ratio)),-1.4,3.4]),o=pd(n.map(l=>1/l.time)),a=n.map(l=>{let c=r(Math.log2(l.ratio)),d=o(1/l.time),h=md(34+259*c+88*d)-206.5,u=87-md(153-39*d-98*(l.ability-5)/70-9),f=e.find(x=>x.id===l.id),m=l===s?"heavy":f.shape??$h(l.maker,l.id),{levels:y,span:g}=qs(m,!1),{hull:p,bells:M}=y[0],E=new Xe().setFromBufferAttribute(p.attributes.position);return M&&E.union(new Xe().setFromBufferAttribute(M.attributes.position)),{...l,u:c,v:d,x:h+xd.x,y:u+xd.y,shape:m,engine:f,box:E,span:g,width:E.max.x-E.min.x}});return{models:a,leader:a[n.indexOf(s)],rulers:ld(a,t.apart)}}function zx(i,t,e){let n=new re().multiplyMatrices(i.projectionMatrix,i.matrixWorldInverse),s=new oe(t.x,t.y,t.z,1).applyMatrix4(n),r=1-2*e/ri;return(r*s.w-s.y)/(n.elements[5]-r*n.elements[7])}function kx(i){let t=i.x+ee.gx*i.scale,e=i.y+ee.gy*i.scale,n=(o,a)=>[[o[0][0],a],...o.slice(1)],s=(o,a)=>[...o.slice(0,-1),[o.at(-1)[0],a]],{home:r}=le;return{...le,zoom:n(le.zoom,i.scale),x:n(le.x,t),y:n(le.y,e),home:{...r,zoom:s(r.zoom,i.scale),x:s(r.x,t),y:s(r.y,e)}}}function _d(i,t={...ee,scale:1}){let e=kx(t),{models:n,leader:s,rulers:r}=Ox(i,e),o=xe(e.height,e.out)/gd,a=u=>u.pad.height+Il*o*(u===s?xe(e.first,e.out):1);r.top=Math.max(...n.map(a))+14;let l;function c(u,f=u,view){let m=u>Pl,y=Math.round((u-Pl)*1e6)/1e6,g=e.home,p=e.count,M=P=>m?g[P]?xe(g[P],y):xe(e[P],e.out):xe(e[P],u),E=P=>m||u<0?0:xe(e[P],u),x=m?1-xe(g.page,y):null,_=p.at.map(P=>m?x:Bx(u-P)),S=(P,H=0)=>_.reduce((K,ft,gt)=>K+ft*(P[gt]-(gt?P[gt-1]:H)),H),A=S(p.view),b=!m&&u>0,T=m?0:p.at.reduce((P,H)=>P+p.kick*Wi(0,p.strike,u-H)*(1-Wi(p.strike,p.settle,u-H)),0),C=m?fd(g.zoom,y):fd(e.zoom,u),N=m?0:xe(e.shake,u),F=M("x")+N*Math.sin(u*61)*.6,z=M("y")+N*Math.sin(u*47+1),L=M("yaw")+(view?.turn??0),V=M("pitch"),$=M("tilt"),J=M("seat"),rt=M("spread"),k=M("lens")/e.distance,Z=new kn(-1,1,1,-1,1,4e3);Z.rotation.set(-V*hd,L*hd,0,"YXZ"),Z.position.set(0,0,1800).applyQuaternion(Z.quaternion),Z.updateMatrixWorld();let[U,st]=e.eye,ot=1-1800*k,lt=2*U/Ai-1,It=1-2*st/ri;Z.projectionMatrix.set(2*C/Ai,0,-lt*k,lt*ot+2*(F-U)/Ai,0,2*C/ri,-It*k,It*ot-2*(z-st)/ri,0,0,-1/2e3,-.9,0,0,-k,ot);
// D1072: transform the whole projection, including the plane and its labels.
// Film frames never supply a view. Coordinates below are in the design viewport.
if (view) {
  const {scale, offset} = view;
  Z.projectionMatrix.premultiply(new re().makeScale(scale, scale, 1).setPosition(offset, 0, 0));
  C *= scale;
}
Z.projectionMatrixInverse.copy(Z.projectionMatrix).invert();let bt=P=>{let H=P.clone().project(Z);return[(1+H.x)*Ai/2,(1-H.y)*ri/2]},q=new I,Y=P=>C/(1-k*(q.copy(P).applyMatrix4(Z.matrixWorldInverse).z+1800)),ct=$*Math.PI/2,mt=(P,H)=>new I(P,H*Math.cos(ct),-H*Math.sin(ct)),et=(P,H)=>bt(mt(P,H)),_t=nn.h/2*Math.cos(ct),Ht=E("rumble"),G=Ht*Math.sin(u*71)*.55,it=Ht*Math.sin(u*89+2),ut=(P,H)=>{let K=34+259*P+88*H-206.5+12.5,ft=-66+39*H+38.5,gt=ve(K,e.row*(P-.5),A)+G,Q=ve(ft,-168+30*H,A)+it;return mt(ve(gt,424*(P-.5),rt),ve(Q,340*(H-.5),rt))},ht=b||m?M("height"):S(p.height,12.69),dt=m?ve(xe(e.first,0),xe(e.first,e.out),J):xe(e.first,u),At=P=>n.indexOf(P),St=P=>xe(e.rise,u-At(P)*e.rank),Ft=m?0:xe(e.near,u),Vt=P=>m?xe(g.fire,y):u>0?xe(e.fire,u-At(P)*e.ignite):0,D=P=>m?0:S(P)*(1+T)*xe(e.spent,u),Gt=D(p.vent),qt=D(p.lamp),R=n.map((P,H)=>{let K=P===s,ft=ut(ve(P.u,ve(P.pad.u,P.pad.seat,J),qn(A)),ve(P.v,P.pad.v,qn(A))),gt=ut(ve(P.u,ve(P.pad.u,P.pad.cost,J),qn(A)),ve(P.v,P.pad.v,qn(A))),tt=(K?ve(1,dt,qn(A)):1)*(m?ve(12.69,ht,A):ht)/gd*(view?.focus===P.id?2.6:1),yt=ve(11.25/P.width,tt,qn(A)),Ut=ft.y+e.stand+(Il-P.box.min.y)*tt,vt=s.ability-P.ability,xt=m?ve(P.y+7.38,g.top-vt*g.step,Math.min(1,A)):ve(ve(P.y+7.38,Ut,qn(_[0])),e.apex-vt*e.step,St(P)),Pt=ve(xt,a(P),J)+(m?0:it*St(P))+(view?.focus===P.id?Math.min(277,a(P)+70)-a(P):0),Nt=new I(ve(P.x+G,ft.x,qn(_[0])),Pt-Il*tt,ft.z+(K?Ft:0));if(l&&u>e.rise[0][0]&&u<e.out){let Mt=Nt.clone();Mt.y+=P.box.max.y*tt;let nt=zx(Z,Mt,xe(l[H],u));Nt.y+=nt,Pt+=nt}let Zt=new re().makeScale(yt,tt,tt).setPosition(Nt);return{m:P,foot:ft,mark:gt,top:Pt,matrix:Zt,at:(Mt,nt)=>bt(new I(Mt,nt,0).applyMatrix4(Zt)),sy:tt,sx:yt,fire:Vt(P),vent:Gt,lamp:qt,k:Y(Nt),lift:m?1:xe(e.lift,u-At(P)*e.rank)}}),v=1/240;return{t:u,home:m?y:0,beats:_,advance:A,zoom:C,cx:F,cy:z,camera:Z,yaw:L,pitch:V,tilt:$,lens:k,project:bt,plate:mt,map:et,grid:ut,rim:_t,rockets:R,fire:Math.max(...R.map(P=>P.fire)),body:M("body"),names:M("names"),bloom:m?xe(e.bloom,e.out):xe(e.bloom,u),dark:m?xe(g.dark,y):u>0?1:qn(S(p.dark)),spill:E("spill"),stars:M("stars"),sky:m?xe(e.sky,e.out):xe(e.sky,u),streak:m?0:(xe(e.sky,u+v)-xe(e.sky,u-v))/(2*v)*e.streak,over:M("open"),beside:Wi(...e.sides,$),room:m?ve(1,p.room[2],xe(g.dark,y)):S(p.room,1),clock:f+9,pad:M("pad"),smoke:M("smoke"),billow:M("billow"),metal:M("metal"),state:m?y<g.lamps?"launch":"bright":u<p.at[0]?"bright":u<p.at[1]?"three":u<p.at[2]?"two":u<0?"one":"launch"}}cd(()=>c(e.out),e.beside);function d(){let u=e.rise[0][0],f=Math.ceil((e.out-u)*120),m=Array.from({length:f+1},(g,p)=>ve(u,e.out,p/f)),y=m.map(g=>c(g).rockets.map(p=>p.at(0,p.m.box.max.y)[1]));return n.map((g,p)=>{let M=y.at(-1)[p],E=y[0][p],x=E;if(M>=x)return m.map(A=>[A,ve(x,M,Wi(u,e.out,A))]);let _=y.map((A,b)=>{E=Math.max(M,Math.min(E,A[p]));let T=ve(x,M,Wi(u,e.out,m[b]));return ve(E,T,Math.min(.8,12/(x-M)))}),S=_.map((A,b)=>{let T=Math.min(6,b,f-b),C=A;for(let N=1;N<=T;N++)C+=_[b-N]+_[b+N];return C/(2*T+1)});return m.map((A,b)=>[A,S[b]])})}l=d();let h=ud(c(e.out));return{tune:e,models:n,leader:s,rulers:r,frame:c,hulls:Cl,nameLayout:u=>M0(u,u.interactive?undefined:h)}}var Hx=["bright","three","two","one","launch"];function Vx(i){if(typeof i!="string")return i.decode?i.decode().then(()=>i):i;let t=new Image;return t.src=i,t.decode().then(()=>t)}var Gx=i=>typeof i=="string"||"width"in i||"codedWidth"in i;async function vd(i){let t=Gx(i)?{bright:i}:i;if(!t.bright)throw Error("deckPicture needs a picture of the Deck");let e=Object.fromEntries(await Promise.all(Object.entries(t).map(async([l,c])=>[l,await Vx(c)]))),n=()=>{let l=document.createElement("canvas");return l.width=ee.w*2,l.height=ee.h*2,l},s=l=>{let c=new dn(l);return c.colorSpace=we,c.anisotropy=8,c},r={},o;function a(l){let c=e[l]?l:"bright";if(r[c])return r[c];let d=n(),h=d.getContext("2d");return h.scale(2,2),h.save(),h.beginPath(),h.roundRect(0,0,ee.w,ee.h,ee.r),h.clip(),h.drawImage(e[c],0,0,ee.w,ee.h),h.globalCompositeOperation="destination-out",h.beginPath(),h.roundRect(ee.gx-nn.w/2,ee.gy-nn.h/2,nn.w,nn.h,6),h.fill(),h.restore(),r[c]=s(d)}return{texture(l,c=0){let d=a(l);if(!c||!e.rest)return d;if(o??=s(n()),o.userData.names!==c||o.userData.state!==l){let h=o.image.getContext("2d");h.globalAlpha=1,h.globalCompositeOperation="copy",h.drawImage(d.image,0,0),h.globalCompositeOperation="source-over",h.globalAlpha=c,h.drawImage(a("rest").image,0,0),o.userData={names:c,state:l},o.needsUpdate=!0}return o},warm(l){for(let c of Hx)l.initTexture(a(c));l.initTexture(this.texture("launch",1))},dispose(){for(let l of[...Object.values(r),o])l?.dispose()}}}var Wx=i=>Number.isFinite(i)?i:null,T0=i=>Number.isFinite(i)&&i>0?i:null;function bd(i,t=1){if(i.length>10)throw RangeError(`At most 10 models, got ${i.length}`);if(!T0(t))throw RangeError("costUnit must be above zero");let e=new Set;return i.map(s=>{let r=s.id??[s.name,s.effort].filter(Boolean).join(" ");if(e.has(r))throw Error("Model listed twice: "+r);e.add(r);let o=Wx(s.ability),a=T0(s.cost),l=T0(s.time);return{id:r,name:s.name,maker:s.maker,effort:s.effort??"",ability:o,cost:a,ratio:a&&a/t,time:l,flies:o!==null&&a!==null&&l!==null}}).sort((s,r)=>(r.ability??-1/0)-(s.ability??-1/0)||0)}var A0="#f7f7f7",Xx=[112,116,122],Md=[14,15,17],qx={zh:{ability:"\u80FD\u529B",cost:"\u6210\u672C\u500D\u7387 \u2192",time:"\u8017\u65F6 \u2197"},en:{ability:"Ability",cost:"Cost ratio \u2192",time:"Time \u2197"}},Js=i=>i-Math.floor(i),Yx=Array.from({length:190},(i,t)=>({x:Js(t*.754877),y:Js(t*.569841),depth:.35+.65*Js(t*.327)**2,size:.5+.8*Js(t*.911)}));function Sd(i,t,e,n,s){let r=i.getContext("2d"),o=qx[s],{rulers:a,nameLayout:l}=t,c=e.k*n;i.width=Math.floor(e.size.w*n),i.height=Math.floor(e.size.h*n),r.setTransform(c,0,0,c,e.x*n,e.y*n);let d=[e.left-1,e.top-1,e.width+2,e.height+2];function h(M,E,x,_=1){r.beginPath(),r.moveTo(...M),r.lineTo(...E),r.strokeStyle=x,r.lineWidth=_,r.stroke()}function u(M,E,x,_,S,A,b){r.beginPath(),r.roundRect(M,E,x,_,S),A&&(r.fillStyle=A,r.fill()),b&&(r.strokeStyle=b,r.lineWidth=1,r.stroke())}function f(M,E,x,_){r.beginPath(),r.arc(M,E,x,0,Math.PI*2),r.fillStyle=_,r.fill()}function m(M,E,x,_,S,A){let b=[[E,x],[E+_,x],[E+_,x+S],[E,x+S]].map(([T,C])=>M.map(T-ee.gx,ee.gy-C));r.beginPath(),b.forEach((T,C)=>r[C?"lineTo":"moveTo"](...T)),r.closePath(),r.fillStyle=A,r.fill()}function y(M){if(M.stars){r.lineCap="round";for(let E of Yx){let x=M.streak*E.depth*2,_=e.height+160,S=Js((E.y*_+M.sky*E.depth*2)/_)*_-80+e.top,A=Js(E.x-M.yaw*.004*E.depth)*e.width+e.left;r.globalAlpha=M.stars*E.depth,h([A,S-x],[A,S+.01],A0,E.size*1.6)}r.globalAlpha=1,r.lineCap="butt"}}function g(M){let E=Xx.map((T,C)=>ve(T,Md[C],M.dark)),x=(T,C=1)=>"rgba("+E.map(N=>N*T).join(",")+","+C+")";r.fillStyle="rgba("+Md.join(",")+","+M.dark+")",r.fillRect(...d),y(M);let[_,S]=M.map(0,0);if(M.spill>.001){let T=620*M.zoom,C=r.createRadialGradient(_,S,120*M.zoom,_,S,T);C.addColorStop(0,"rgba(255,214,186,"+M.spill+")"),C.addColorStop(.45,"rgba(255,196,160,"+M.spill*.35+")"),C.addColorStop(1,"rgba(255,190,150,0)"),r.fillStyle=C,r.fillRect(...d)}if(r.save(),r.shadowColor="rgba(0,0,0,"+le.shadow*(1-M.tilt)+")",r.shadowBlur=34*M.zoom*c,r.shadowOffsetY=16*M.zoom*c,M.tilt<.02){let[T,C]=M.map(-ee.gx,ee.gy);u(T+1,C+1,ee.w*M.zoom-2,ee.h*M.zoom-2,ee.r*M.zoom,x(1))}else m(M,0,0,ee.w,ee.h,x(1));r.restore(),m(M,ee.gx-nn.w/2,ee.gy-nn.h/2,nn.w,nn.h,"#08090b");let A=(T,C)=>M.project(M.grid(T,C)),b=T=>T?"#565b61":"#2a2e33";for(let[T,C]of a.grid.cost)h(A(T,0),A(T,1),b(C));for(let[T,C]of a.grid.time)h(A(0,T),A(1,T),b(C));r.setLineDash([2,4]);for(let T of M.rockets)h(M.project(T.mark),T.at(0,E0),"#74787c");if(r.setLineDash([]),M.names){r.save(),r.globalAlpha=M.names;let T=M.grid(0,0),C=k=>M.project(T.clone().setY(k)),N="#ffb27a",F="#cecbc6";h(A(0,0),C(a.top),"#aaa"),h(A(1,0),A(1,1),F),h(A(0,0),A(1,0),N),r.font='500 14px "Noto Sans CJK SC","PingFang SC",system-ui,sans-serif';let z=(k,[Z,U],st="center",ot=A0)=>{r.textAlign=st,r.fillStyle=ot,r.fillText(k,Z,U+5)},[L,V]=C(a.top);z(o.ability,[L,V-17]);for(let[k,Z]of a.ability){let[U,st]=C(k);h([U-6,st],[U,st],A0),z(Z,[U-11,st],"right")}for(let[k,Z]of a.cost){let[U,st]=A(k,0);h([U,st],[U,st-7],N),z(Z,[U,st+19],"center",N)}let[$,J]=A(1,0),[,rt]=A(1,1);z(o.cost,[$,J+44],"right",N),z(o.time,[$+16,rt-16],"left",F);for(let[k,[Z,U]]of[...a.time].reverse().entries()){let[st,ot]=A(1,Z),lt=rt+9+k*22;h([st,ot],[$+10,lt],F),z(U,[$+16,lt],"left",F)}for(let k of M.rockets)f(...M.project(k.mark),3,"#bfc2c4");for(let{x:k,y:Z,w:U,h:st,text:ot,tie:lt}of l(M).names)lt&&h([lt.from.x,lt.from.y],[lt.to.x,lt.to.y],"#828488"),u(k,Z,U,st,st/2,"#17181a","#67696b"),z(ot,[k+U/2,Z+st/2]);r.restore()}r.globalAlpha=1}function p(){r.clearRect(...d)}return{clear:p,draw(M){p(),g(M)}}}var wd={exposure:1.05,bloom:[.8,.75,.28,.86]};function Ed(){return new si(ee.w,ee.h).translate(ee.w/2-ee.gx,ee.gy-ee.h/2,0)}function Td(i,t,e,n,s,r){let{size:o,k:a}=s,l=Math.floor(o.w*r),c=Math.floor(o.h*r),d=new re().makeScale(a*Ai/o.w,a*ri/o.h,1),h={type:Be},u=new Te(l,c,{...h,samples:4}),f=new Te(l,c,{...h,depthBuffer:!1}),m=new $s(new at(l,c),...wd.bloom.slice(1));Object.assign(m.blendMaterial,{blending:Oi,blendSrc:Vn,blendDst:Vn,blendSrcAlpha:Fs,blendDstAlpha:Vn});let y=new Gi(new pe({...Ys,uniforms:{tDiffuse:{value:u.texture},opacity:{value:1}},blending:fn,depthTest:!1,depthWrite:!1})),g=new Gi(new Ps({uniforms:{tDiffuse:{value:f.texture},toneMappingExposure:{value:wd.exposure},glass:{value:new oe},over:{value:0},beside:{value:0}},vertexShader:`precision highp float;
        attribute vec3 position; attribute vec2 uv; varying vec2 at;
        void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,fragmentShader:`precision highp float;
        uniform sampler2D tDiffuse; uniform vec4 glass; uniform float over, beside;
        #include <tonemapping_pars_fragment>
        #include <colorspace_pars_fragment>
        varying vec2 at;
        void main() {
          vec4 c = texture2D(tDiffuse, at);
          vec2 p = gl_FragCoord.xy;
          bool behind = p.x > glass.x && p.y > glass.y && p.x < glass.z && p.y < glass.w;
          float open = behind ? 1.0 : p.y >= glass.w ? max(over, beside) : beside;
          vec3 rgb = sRGBTransferOETF(vec4(ACESFilmicToneMapping(max(c.rgb, 0.0)), 1.0)).rgb;
          gl_FragColor = vec4(rgb, clamp(c.a, 0.0, 1.0)) * open;
        }`,blending:Oi,blendSrc:Vn,blendDst:$r,depthTest:!1,depthWrite:!1,transparent:!0})),p=new Ni,M=new se(n,new Fe({transparent:!0,depthTest:!1,depthWrite:!1}));return p.add(M),{setFleet(fleet){e=fleet},camera(E){let x=E.camera.clone();return x.projectionMatrix.premultiply(d),x.projectionMatrixInverse.copy(x.projectionMatrix).invert(),x},window(E){let x=[],_=[];for(let S of[-1,1])for(let A of[-1,1]){let b=E.map(S*nn.w/2,A*nn.h/2);x.push(s.x+a*b[0]),_.push(o.h-(s.y+a*b[1]))}return[Math.min(...x),Math.min(..._),Math.max(...x),Math.max(..._)]},render(E,x){let _=this.window(E);i.setRenderTarget(null),i.setScissorTest(!1),i.clear(),M.material.map!==x&&(M.material.map=x,M.material.needsUpdate=!0),M.rotation.x=-E.tilt*Math.PI/2,M.material.color.setScalar(E.room),M.material.opacity=E.body,i.render(p,E.camera),e.illuminate(i,E,x),i.setRenderTarget(u),i.clear(),i.render(t,E.camera),i.setRenderTarget(f),y.render(i),m.strength=E.bloom,m.render(i,null,f),i.setRenderTarget(null);let S=g.material.uniforms;if(S.glass.value.fromArray(_.map(A=>A*r)),S.over.value=E.over,S.beside.value=E.beside,g.render(i),i.clearDepth(),E.beside<1){let[A,b,T,C]=_;i.setScissor(A,b,T-A,C-b),i.setScissorTest(!0)}E.camera.layers.set(2),i.render(t,E.camera),E.camera.layers.set(0),i.setScissorTest(!1)},dispose(){for(let E of[u,f,m,y,g,M.material])E.dispose();y.material.dispose(),g.material.dispose()}}}function Ad(i,t,e){i.heavy.visible=e,i.racer.visible=!e&&t.racer,i.stdParts.forEach(o=>o.visible=!e),i.halo.visible=!1,t.fuel==="lo"&&(i.outer.material.fragmentShader=i.SOOT_F,i.outer.material.blending=Hn,i.outer.material.needsUpdate=!0);let n=i.FUEL[t.fuel];for(let[o,a]of[[i.outer,n.o],[i.inner,n.i]])o.material.uniforms.c0.value.set(a[0]),o.material.uniforms.c1.value.set(a[1]);i.light.color.set(n.light);let s=Math.max(.15,Math.min(1,(Math.log10(t.cost)+2.2)/2.8));i.outer.scale.set(.8+s*.6,.6+s*1.2,.8+s*.6),i.inner.scale.set(1,.7+s*.6,1),i.light.intensity=.6+s*1.4,i.g.rotation.y=-.2-.4*Math.PI;let r=e?i.heavy:i.stdParts[0];return{root:i.g,parts:i,span:e?i.heavySpan:i.span,animate(o){for(let{material:a}of[i.outer,i.inner,...i.bOuter])a.uniforms.t.value=o,a.uniforms.k.value=1},dressed(){let o=!0,a=!0;return r.traverse(({material:l})=>{let c=l?.userData?.livery;c?o&&=!!l.map&&(!l.isMeshPhysicalMaterial||!!l.metalnessMap)&&(!c.uHeadOn.value||!!c.uPatOn.value):l?.map?.isCanvasTexture&&(a&&=l.map.version>1||!Zs(t.developerId).glyph)}),{hull:o,mark:a}},dispose(){let o=new Set(i.mats);i.ring.geometry.dispose(),o.add(i.ring.material),i.g.traverse(a=>{a.geometry&&!a.geometry.userData.shared&&a.geometry.dispose(),a.material&&o.add(a.material)});for(let a of o){for(let l of[...Object.values(a),a.userData.livery?.uPat.value])l?.isTexture&&l!==a.envMap&&l.dispose();a.dispose()}}}}function Rd(){for(let{levels:i}of Ws.values())for(let{hull:t,bells:e}of i)t.dispose(),e?.dispose();for(let i of Xs.values())i.dispose();Ws.clear(),Xs.clear()}wt.line={worldUnits:{value:1},linewidth:{value:1},resolution:{value:new at},dashOffset:{value:0},dashScale:{value:1},dashSize:{value:1},gapSize:{value:1}};Qe.line={uniforms:Ei.merge([wt.common,wt.fog,wt.line]),vertexShader:`
		#include <common>
		#include <color_pars_vertex>
		#include <fog_pars_vertex>
		#include <logdepthbuf_pars_vertex>
		#include <clipping_planes_pars_vertex>

		uniform float linewidth;
		uniform vec2 resolution;

		attribute vec3 instanceStart;
		attribute vec3 instanceEnd;

		attribute vec3 instanceColorStart;
		attribute vec3 instanceColorEnd;

		#ifdef WORLD_UNITS

			varying vec4 worldPos;
			varying vec3 worldStart;
			varying vec3 worldEnd;

			#ifdef USE_DASH

				varying vec2 vUv;

			#endif

		#else

			varying vec2 vUv;

		#endif

		#ifdef USE_DASH

			uniform float dashScale;
			attribute float instanceDistanceStart;
			attribute float instanceDistanceEnd;
			varying float vLineDistance;

		#endif

		float trimSegmentAlpha( const in vec4 start, const in vec4 end ) {

			// compute the interpolation factor needed to trim the segment so it terminates
			// between the camera plane and the near plane

			// conservative estimate of the near plane
			float a = projectionMatrix[ 2 ][ 2 ]; // 3nd entry in 3th column
			float b = projectionMatrix[ 3 ][ 2 ]; // 3nd entry in 4th column

			// we need different nearEstimate formula for reversed and default depth buffer
			// a is positive with a reversed depth buffer so it can be used for controlling the code flow
			float nearEstimate = ( a > 0.0 ) ? ( - b / ( a + 1.0 ) ) : ( - 0.5 * b / a );

			return ( nearEstimate - start.z ) / ( end.z - start.z );

		}

		void main() {

			#ifdef USE_COLOR

				vColor.xyz = ( position.y < 0.5 ) ? instanceColorStart : instanceColorEnd;

			#endif

			float aspect = resolution.x / resolution.y;

			// camera space
			vec4 start = modelViewMatrix * vec4( instanceStart, 1.0 );
			vec4 end = modelViewMatrix * vec4( instanceEnd, 1.0 );

			#ifdef USE_DASH

				float lineDistanceStart = dashScale * instanceDistanceStart;
				float lineDistanceEnd = dashScale * instanceDistanceEnd;

			#endif

			#ifdef WORLD_UNITS

				worldStart = start.xyz;
				worldEnd = end.xyz;

			#else

				vUv = uv;

			#endif

			// special case for perspective projection, and segments that terminate either in, or behind, the camera plane
			// clearly the gpu firmware has a way of addressing this issue when projecting into ndc space
			// but we need to perform ndc-space calculations in the shader, so we must address this issue directly
			// perhaps there is a more elegant solution -- WestLangley

			bool perspective = ( projectionMatrix[ 2 ][ 3 ] == - 1.0 ); // 4th entry in the 3rd column

			if ( perspective ) {

				if ( start.z < 0.0 && end.z >= 0.0 ) {

					float alpha = trimSegmentAlpha( start, end );
					end.xyz = mix( start.xyz, end.xyz, alpha );

					#ifdef USE_DASH

						lineDistanceEnd = mix( lineDistanceStart, lineDistanceEnd, alpha );

					#endif

				} else if ( end.z < 0.0 && start.z >= 0.0 ) {

					float alpha = trimSegmentAlpha( end, start );
					start.xyz = mix( end.xyz, start.xyz, alpha );

					#ifdef USE_DASH

						lineDistanceStart = mix( lineDistanceEnd, lineDistanceStart, alpha );

					#endif

				}

			}

			#ifdef USE_DASH

				vLineDistance = ( position.y < 0.5 ) ? lineDistanceStart : lineDistanceEnd;
				vUv = uv;

			#endif

			// clip space
			vec4 clipStart = projectionMatrix * start;
			vec4 clipEnd = projectionMatrix * end;

			// ndc space
			vec3 ndcStart = clipStart.xyz / clipStart.w;
			vec3 ndcEnd = clipEnd.xyz / clipEnd.w;

			// direction
			vec2 dir = ndcEnd.xy - ndcStart.xy;

			// account for clip-space aspect ratio
			dir.x *= aspect;
			dir = normalize( dir );

			#ifdef WORLD_UNITS

				vec3 worldDir = normalize( end.xyz - start.xyz );
				vec3 tmpFwd = normalize( mix( start.xyz, end.xyz, 0.5 ) );
				vec3 worldUp = normalize( cross( worldDir, tmpFwd ) );
				vec3 worldFwd = cross( worldDir, worldUp );
				worldPos = position.y < 0.5 ? start: end;

				// height offset
				float hw = linewidth * 0.5;
				worldPos.xyz += position.x < 0.0 ? hw * worldUp : - hw * worldUp;

				// don't extend the line if we're rendering dashes because we
				// won't be rendering the endcaps
				#ifndef USE_DASH

					// cap extension
					worldPos.xyz += position.y < 0.5 ? - hw * worldDir : hw * worldDir;

					// add width to the box
					worldPos.xyz += worldFwd * hw;

					// endcaps
					if ( position.y > 1.0 || position.y < 0.0 ) {

						worldPos.xyz -= worldFwd * 2.0 * hw;

					}

				#endif

				// project the worldpos
				vec4 clip = projectionMatrix * worldPos;

				// shift the depth of the projected points so the line
				// segments overlap neatly
				vec3 clipPose = ( position.y < 0.5 ) ? ndcStart : ndcEnd;
				clip.z = clipPose.z * clip.w;

			#else

				vec2 offset = vec2( dir.y, - dir.x );
				// undo aspect ratio adjustment
				dir.x /= aspect;
				offset.x /= aspect;

				// sign flip
				if ( position.x < 0.0 ) offset *= - 1.0;

				// endcaps
				if ( position.y < 0.0 ) {

					offset += - dir;

				} else if ( position.y > 1.0 ) {

					offset += dir;

				}

				// adjust for linewidth
				offset *= linewidth;

				// adjust for clip-space to screen-space conversion // maybe resolution should be based on viewport ...
				offset /= resolution.y;

				// select end
				vec4 clip = ( position.y < 0.5 ) ? clipStart : clipEnd;

				// back to clip space
				offset *= clip.w;

				clip.xy += offset;

			#endif

			gl_Position = clip;

			vec4 mvPosition = ( position.y < 0.5 ) ? start : end; // this is an approximation

			#include <logdepthbuf_vertex>
			#include <clipping_planes_vertex>
			#include <fog_vertex>

		}
		`,fragmentShader:`
		uniform vec3 diffuse;
		uniform float opacity;
		uniform float linewidth;

		#ifdef USE_DASH

			uniform float dashOffset;
			uniform float dashSize;
			uniform float gapSize;

		#endif

		varying float vLineDistance;

		#ifdef WORLD_UNITS

			varying vec4 worldPos;
			varying vec3 worldStart;
			varying vec3 worldEnd;

			#ifdef USE_DASH

				varying vec2 vUv;

			#endif

		#else

			varying vec2 vUv;

		#endif

		#include <common>
		#include <color_pars_fragment>
		#include <fog_pars_fragment>
		#include <logdepthbuf_pars_fragment>
		#include <clipping_planes_pars_fragment>

		vec2 closestLineToLine(vec3 p1, vec3 p2, vec3 p3, vec3 p4) {

			float mua;
			float mub;

			vec3 p13 = p1 - p3;
			vec3 p43 = p4 - p3;

			vec3 p21 = p2 - p1;

			float d1343 = dot( p13, p43 );
			float d4321 = dot( p43, p21 );
			float d1321 = dot( p13, p21 );
			float d4343 = dot( p43, p43 );
			float d2121 = dot( p21, p21 );

			float denom = d2121 * d4343 - d4321 * d4321;

			float numer = d1343 * d4321 - d1321 * d4343;

			mua = numer / denom;
			mua = clamp( mua, 0.0, 1.0 );
			mub = ( d1343 + d4321 * ( mua ) ) / d4343;
			mub = clamp( mub, 0.0, 1.0 );

			return vec2( mua, mub );

		}

		void main() {

			float alpha = opacity;
			vec4 diffuseColor = vec4( diffuse, alpha );

			#include <clipping_planes_fragment>

			#ifdef USE_DASH

				if ( vUv.y < - 1.0 || vUv.y > 1.0 ) discard; // discard endcaps

				if ( mod( vLineDistance + dashOffset, dashSize + gapSize ) > dashSize ) discard; // todo - FIX

			#endif

			#ifdef WORLD_UNITS

				// Find the closest points on the view ray and the line segment
				vec3 rayEnd = normalize( worldPos.xyz ) * 1e5;
				vec3 lineDir = worldEnd - worldStart;
				vec2 params = closestLineToLine( worldStart, worldEnd, vec3( 0.0, 0.0, 0.0 ), rayEnd );

				vec3 p1 = worldStart + lineDir * params.x;
				vec3 p2 = rayEnd * params.y;
				vec3 delta = p1 - p2;
				float len = length( delta );
				float norm = len / linewidth;

				#ifndef USE_DASH

					#ifdef USE_ALPHA_TO_COVERAGE

						float dnorm = fwidth( norm );
						alpha = 1.0 - smoothstep( 0.5 - dnorm, 0.5 + dnorm, norm );

					#else

						if ( norm > 0.5 ) {

							discard;

						}

					#endif

				#endif

			#else

				#ifdef USE_ALPHA_TO_COVERAGE

					// artifacts appear on some hardware if a derivative is taken within a conditional
					float a = vUv.x;
					float b = ( vUv.y > 0.0 ) ? vUv.y - 1.0 : vUv.y + 1.0;
					float len2 = a * a + b * b;
					float dlen = fwidth( len2 );

					if ( abs( vUv.y ) > 1.0 ) {

						alpha = 1.0 - smoothstep( 1.0 - dlen, 1.0 + dlen, len2 );

					}

				#else

					if ( abs( vUv.y ) > 1.0 ) {

						float a = vUv.x;
						float b = ( vUv.y > 0.0 ) ? vUv.y - 1.0 : vUv.y + 1.0;
						float len2 = a * a + b * b;

						if ( len2 > 1.0 ) discard;

					}

				#endif

			#endif

			#include <logdepthbuf_fragment>
			#include <color_fragment>

			gl_FragColor = vec4( diffuseColor.rgb, alpha );

			#include <tonemapping_fragment>
			#include <colorspace_fragment>
			#include <fog_fragment>
			#include <premultiplied_alpha_fragment>

		}
		`};var Ks=class extends pe{constructor(t){super({type:"LineMaterial",uniforms:Ei.clone(Qe.line.uniforms),vertexShader:Qe.line.vertexShader,fragmentShader:Qe.line.fragmentShader,clipping:!0}),this.isLineMaterial=!0,this.setValues(t)}get color(){return this.uniforms.diffuse.value}set color(t){this.uniforms.diffuse.value=t}get worldUnits(){return"WORLD_UNITS"in this.defines}set worldUnits(t){t===!0!==this.worldUnits&&(this.needsUpdate=!0),t===!0?this.defines.WORLD_UNITS="":delete this.defines.WORLD_UNITS}get linewidth(){return this.uniforms.linewidth.value}set linewidth(t){this.uniforms.linewidth&&(this.uniforms.linewidth.value=t)}get dashed(){return"USE_DASH"in this.defines}set dashed(t){t===!0!==this.dashed&&(this.needsUpdate=!0),t===!0?this.defines.USE_DASH="":delete this.defines.USE_DASH}get dashScale(){return this.uniforms.dashScale.value}set dashScale(t){this.uniforms.dashScale.value=t}get dashSize(){return this.uniforms.dashSize.value}set dashSize(t){this.uniforms.dashSize.value=t}get dashOffset(){return this.uniforms.dashOffset.value}set dashOffset(t){this.uniforms.dashOffset.value=t}get gapSize(){return this.uniforms.gapSize.value}set gapSize(t){this.uniforms.gapSize.value=t}get opacity(){return this.uniforms.opacity.value}set opacity(t){this.uniforms&&(this.uniforms.opacity.value=t)}get resolution(){return this.uniforms.resolution.value}set resolution(t){this.uniforms.resolution.value.copy(t)}get alphaToCoverage(){return"USE_ALPHA_TO_COVERAGE"in this.defines}set alphaToCoverage(t){this.defines&&(t===!0!==this.alphaToCoverage&&(this.needsUpdate=!0),t===!0?this.defines.USE_ALPHA_TO_COVERAGE="":delete this.defines.USE_ALPHA_TO_COVERAGE)}};var Cd=new Xe,Ll=new I,js=class extends Wr{constructor(){super(),this.isLineSegmentsGeometry=!0,this.type="LineSegmentsGeometry";let t=[-1,2,0,1,2,0,-1,1,0,1,1,0,-1,0,0,1,0,0,-1,-1,0,1,-1,0],e=[-1,2,1,2,-1,1,1,1,-1,-1,1,-1,-1,-2,1,-2],n=[0,2,1,2,3,1,2,4,3,4,5,3,4,6,5,6,7,5];this.setIndex(n),this.setAttribute("position",new jt(t,3)),this.setAttribute("uv",new jt(e,2))}applyMatrix4(t){let e=this.attributes.instanceStart,n=this.attributes.instanceEnd;return e!==void 0&&(e.applyMatrix4(t),n.applyMatrix4(t),e.needsUpdate=!0),this.boundingBox!==null&&this.computeBoundingBox(),this.boundingSphere!==null&&this.computeBoundingSphere(),this}setPositions(t){let e;t instanceof Float32Array?e=t:Array.isArray(t)&&(e=new Float32Array(t));let n=new vi(e,6,1);return this.setAttribute("instanceStart",new tn(n,3,0)),this.setAttribute("instanceEnd",new tn(n,3,3)),this.instanceCount=this.attributes.instanceStart.count,this.computeBoundingBox(),this.computeBoundingSphere(),this}setColors(t){let e;t instanceof Float32Array?e=t:Array.isArray(t)&&(e=new Float32Array(t));let n=new vi(e,6,1);return this.setAttribute("instanceColorStart",new tn(n,3,0)),this.setAttribute("instanceColorEnd",new tn(n,3,3)),this}fromWireframeGeometry(t){return this.setPositions(t.attributes.position.array),this}fromEdgesGeometry(t){return this.setPositions(t.attributes.position.array),this}fromMesh(t){return this.fromWireframeGeometry(new Nr(t.geometry)),this}fromLineSegments(t){let e=t.geometry;return this.setPositions(e.attributes.position.array),this}computeBoundingBox(){this.boundingBox===null&&(this.boundingBox=new Xe);let t=this.attributes.instanceStart,e=this.attributes.instanceEnd;t!==void 0&&e!==void 0&&(this.boundingBox.setFromBufferAttribute(t),Cd.setFromBufferAttribute(e),this.boundingBox.union(Cd))}computeBoundingSphere(){this.boundingSphere===null&&(this.boundingSphere=new Bn),this.boundingBox===null&&this.computeBoundingBox();let t=this.attributes.instanceStart,e=this.attributes.instanceEnd;if(t!==void 0&&e!==void 0){let n=this.boundingSphere.center;this.boundingBox.getCenter(n);let s=0;for(let r=0,o=t.count;r<o;r++)Ll.fromBufferAttribute(t,r),s=Math.max(s,n.distanceToSquared(Ll)),Ll.fromBufferAttribute(e,r),s=Math.max(s,n.distanceToSquared(Ll));this.boundingSphere.radius=Math.sqrt(s),isNaN(this.boundingSphere.radius)&&console.error("THREE.LineSegmentsGeometry.computeBoundingSphere(): Computed radius is NaN. The instanced position data is likely to have NaN values.",this)}}toJSON(){}};var R0=new oe,Id=new I,Pd=new I,Oe=new oe,ze=new oe,Yn=new oe,C0=new I,I0=new re,ke=new Xr,Ld=new I,Dl=new Xe,Ul=new Bn,$n=new oe,Zn,Xi;function Dd(i,t,e){return $n.set(0,0,-t,1).applyMatrix4(i.projectionMatrix),$n.multiplyScalar(1/$n.w),$n.x=Xi/e.width,$n.y=Xi/e.height,$n.applyMatrix4(i.projectionMatrixInverse),$n.multiplyScalar(1/$n.w),Math.abs(Math.max($n.x,$n.y))}function $x(i,t){let e=i.matrixWorld,n=i.geometry,s=n.attributes.instanceStart,r=n.attributes.instanceEnd,o=Math.min(n.instanceCount,s.count);for(let a=0,l=o;a<l;a++){ke.start.fromBufferAttribute(s,a),ke.end.fromBufferAttribute(r,a),ke.applyMatrix4(e);let c=new I,d=new I;Zn.distanceSqToSegment(ke.start,ke.end,d,c),d.distanceTo(c)<Xi*.5&&t.push({point:d,pointOnLine:c,distance:Zn.origin.distanceTo(d),object:i,face:null,faceIndex:a,uv:null,uv1:null})}}function Zx(i,t,e){let n=t.projectionMatrix,r=i.material.resolution,o=i.matrixWorld,a=i.geometry,l=a.attributes.instanceStart,c=a.attributes.instanceEnd,d=Math.min(a.instanceCount,l.count),h=-t.near;Zn.at(1,Yn),Yn.w=1,Yn.applyMatrix4(t.matrixWorldInverse),Yn.applyMatrix4(n),Yn.multiplyScalar(1/Yn.w),Yn.x*=r.x/2,Yn.y*=r.y/2,Yn.z=0,C0.copy(Yn),I0.multiplyMatrices(t.matrixWorldInverse,o);for(let u=0,f=d;u<f;u++){if(Oe.fromBufferAttribute(l,u),ze.fromBufferAttribute(c,u),Oe.w=1,ze.w=1,Oe.applyMatrix4(I0),ze.applyMatrix4(I0),Oe.z>h&&ze.z>h)continue;if(Oe.z>h){let E=Oe.z-ze.z,x=(Oe.z-h)/E;Oe.lerp(ze,x)}else if(ze.z>h){let E=ze.z-Oe.z,x=(ze.z-h)/E;ze.lerp(Oe,x)}Oe.applyMatrix4(n),ze.applyMatrix4(n),Oe.multiplyScalar(1/Oe.w),ze.multiplyScalar(1/ze.w),Oe.x*=r.x/2,Oe.y*=r.y/2,ze.x*=r.x/2,ze.y*=r.y/2,ke.start.copy(Oe),ke.start.z=0,ke.end.copy(ze),ke.end.z=0;let y=ke.closestPointToPointParameter(C0,!0);ke.at(y,Ld);let g=so.lerp(Oe.z,ze.z,y),p=g>=-1&&g<=1,M=C0.distanceTo(Ld)<Xi*.5;if(p&&M){ke.start.fromBufferAttribute(l,u),ke.end.fromBufferAttribute(c,u),ke.start.applyMatrix4(o),ke.end.applyMatrix4(o);let E=new I,x=new I;Zn.distanceSqToSegment(ke.start,ke.end,x,E),e.push({point:x,pointOnLine:E,distance:Zn.origin.distanceTo(x),object:i,face:null,faceIndex:u,uv:null,uv1:null})}}}var Nl=class extends se{constructor(t=new js,e=new Ks({color:Math.random()*16777215})){super(t,e),this.isLineSegments2=!0,this.type="LineSegments2"}computeLineDistances(){let t=this.geometry,e=t.attributes.instanceStart,n=t.attributes.instanceEnd,s=new Float32Array(2*e.count);for(let o=0,a=0,l=e.count;o<l;o++,a+=2)Id.fromBufferAttribute(e,o),Pd.fromBufferAttribute(n,o),s[a]=a===0?0:s[a-1],s[a+1]=s[a]+Id.distanceTo(Pd);let r=new vi(s,2,1);return t.setAttribute("instanceDistanceStart",new tn(r,1,0)),t.setAttribute("instanceDistanceEnd",new tn(r,1,1)),this}raycast(t,e){let n=this.material.worldUnits,s=t.camera;if(s===null&&!n&&console.error('LineSegments2: "Raycaster.camera" needs to be set in order to raycast against LineSegments2 while worldUnits is set to false.'),n===!1&&(this.material.resolution.x===0||this.material.resolution.y===0))return;let r=t.params.Line2!==void 0&&t.params.Line2.threshold||0;Zn=t.ray;let o=this.matrixWorld,a=this.geometry,l=this.material;Xi=l.linewidth+r,a.boundingSphere===null&&a.computeBoundingSphere(),Ul.copy(a.boundingSphere).applyMatrix4(o);let c;if(n)c=Xi*.5;else{let h=Math.max(s.near,Ul.distanceToPoint(Zn.origin));c=Dd(s,h,l.resolution)}if(Ul.radius+=c,Zn.intersectsSphere(Ul)===!1)return;a.boundingBox===null&&a.computeBoundingBox(),Dl.copy(a.boundingBox).applyMatrix4(o);let d;if(n)d=Xi*.5;else{let h=Math.max(s.near,Dl.distanceToPoint(Zn.origin));d=Dd(s,h,l.resolution)}Dl.expandByScalar(d),Zn.intersectsBox(Dl)!==!1&&(n?$x(this,e):Zx(this,s,e))}onBeforeRender(t){let e=this.material.uniforms;e&&e.resolution&&(t.getViewport(R0),this.material.uniforms.resolution.value.set(R0.z,R0.w))}};function Jx(i,t){let e=i.attributes.position,n=i.index,s=[],r=new hn,o=new I;for(let d=0;d<(n?.count??e.count);d+=3){let h=n?n.getX(d):d,u=n?n.getX(d+1):d+1,f=n?n.getX(d+2):d+2;r.setFromAttributeAndIndices(e,h,u,f),r.getNormal(o).dot(t)>0&&s.push(h,u,f)}let a=new fe().setAttribute("position",e).setIndex(s),l=new wr(a,32),c=new js().fromEdgesGeometry(l);return a.dispose(),l.dispose(),c}function Ud(i,t,e){i.animate(0),i.root.updateMatrixWorld(!0);let n=e.clone().negate(),s=new Fe({color:"#08090b",side:qe,polygonOffset:!0,polygonOffsetFactor:1,polygonOffsetUnits:2,clippingPlanes:[n]}),r=new Ks({color:"#f7f7f7",clippingPlanes:[n]}),o=[];i.root.traverse(l=>{l.isMesh&&(l.geometry===t.hull||l.geometry===t.bells)&&o.push(l)});let a=o.map(l=>{let c=new I(0,0,1).transformDirection(l.matrixWorld.clone().invert()),d=new se(l.geometry,s),h=new Nl(Jx(l.geometry,c),r);return h.renderOrder=1,h.layers.set(2),d.layers.set(2),d.add(h),l.parent.add(d),{body:l,surface:d,lines:h}});return{drawings:a,dispose(){for(let{lines:l}of a)l.geometry.dispose();s.dispose(),r.dispose()},pose(l,c){for(let{surface:d}of a)d.visible=c<=-e.constant;n.copy(e).negate(),r.linewidth=Math.sqrt(l)}}}function Qs(i,t){for(let[e,n]of t){if(i.split(e).length!==2)throw Error("Shader changed: "+e);i=i.replace(e,()=>n)}return i}var Fl="#include <opaque_fragment>";function P0(i){let[t,e,n]=i.split("void main(){");if(!e||n)throw Error("Shader changed: main");return t+"void main(){"+e.replace(/\b(vUv|vR)\b/g,s=>`clamp(${s},0.,1.)`)}var Kx=i=>Qs(i,[["float a=vUv.y;","float a=vUv.y; float live=smoothstep(0.,.3,a);"],[".82+.18*sin(t*38.+a*22.)+.08*sin(","1.-live*(.18-.18*sin(t*38.+a*22.))+live*.08*sin("],[".85+.15*sin(a*26.-t*20.)","1.-live*(.15-.15*sin(a*26.-t*20.))"],["(.35+.65*pow(vR,1.2))","vR"]]),jx=i=>Qs(i,[["vec2 p=vec2(vUv.x*6.,","vec2 p=vec2(fract(vUv.x+.5)*6.,"],["float n=nz(p)*.6+nz(p*2.3)*.4;","p+=.7*vec2(nz(p*1.3+7.),nz(p*1.3+19.)); float n=nz(mat2(.8,.6,-.6,.8)*p*1.1)*.5+nz(mat2(.6,.8,-.8,.6)*p*2.6)*.3+nz(mat2(.28,.96,-.96,.28)*p*5.7)*.2;"],["smoothstep(.3,.72,n)*k*pow(vR,.6)","smoothstep(.26,.76,n)*k*pow(vR,1.4)"]]);function Qx(i,t){let n=new gi(Array.from({length:25},(r,o)=>{let a=1-o/24,l=1+le.flame.swell*so.smoothstep(a,0,.14);return new at(Math.max(4e-4,i*l*(1-a)**.6),-a*t)}),32),s=n.attributes.uv;for(let r=0;r<s.count;r++)s.setY(r,1-s.getY(r));return n}function ty({levels:i,nozzles:t}){let e=i[0].bells.attributes.position,n=Math.min(...t.map(o=>Math.hypot(o.x,o.z)-o.r)),s=1/0,r=0;for(let o=0;o<e.count;o++)s=Math.min(s,e.getY(o));for(let o=0;o<e.count;o++){let a=Math.hypot(e.getX(o),e.getZ(o));e.getY(o)<s+.04&&a<=n+.001&&(r=Math.max(r,a))}return{low:s,reach:r}}function ey(i){let t=i.onBeforeCompile,e=(le.shine/2).toFixed(4),n=Qs(Qt.bumpmap_pars_fragment,[["return normalize( abs( fDet ) * surf_norm - vGrad );",`vec3 perturbed = abs( fDet ) * surf_norm - vGrad;
       float length2 = dot(perturbed, perturbed);
       return length2 > 0.0 ? perturbed * inversesqrt(length2) : surf_norm;`]]);i.onBeforeCompile=(s,r)=>{t.call(i,s,r),i.isMeshPhysicalMaterial&&(s.fragmentShader=s.fragmentShader.replace("#include <bumpmap_pars_fragment>",n)),s.fragmentShader=Qs(s.fragmentShader,[[Fl,`float peak = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b));
        if (peak > ${e})
          outgoingLight *= ${e} * (2.0 - exp(1.0 - peak / ${e})) / peak;
        ${Fl}`]])}}function ny(i,t){i.uniforms.away=t,i.vertexShader=`uniform float away;
`+Qs(i.vertexShader,[["vViewPosition = - mvPosition.xyz;","vViewPosition = - mvPosition.xyz + away * normalize( transformedNormal );"]]),i.fragmentShader=Qs(i.fragmentShader,[[Fl,`vec3 fall = reflectedLight.directDiffuse / max(diffuseColor.rgb, vec3(1e-4));
      outgoingLight /= 1.0 + max(fall.r, max(fall.g, fall.b)) / ${le.lit.toFixed(4)};
      ${Fl}`]])}function iy(i,t){let e=new Br({transparent:!0,depthTest:!1,depthWrite:!1,...Nd}),n=e.userData.away={value:0};e.onBeforeCompile=r=>ny(r,n);let s=new se(t,e);return s.layers.set(1),i.add(s),s}var Nd={blending:Oi,blendSrc:Yr,blendDst:Vn,blendSrcAlpha:Fs,blendDstAlpha:Vn};function sy(i){let t=new pe({transparent:!0,depthWrite:!1,uniforms:{phase:{value:0},strength:{value:0}},vertexShader:`
      varying vec2 sheet;
      void main() {
        sheet = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,fragmentShader:`
      varying vec2 sheet;
      uniform float phase, strength;
      void main() {
        float down = 1. - sheet.y;
        float x = sheet.x * 2. - 1.;
        float flow = down * 7. - phase;
        float drift = .09 * sin(flow + 3. * x) + .04 * sin(2.3 * flow - 7. * x);
        float width = .51 + .18 * down + .09 * sin(1.6 * flow + x);
        float edge = 1. - smoothstep(.15, width, abs(x - drift));
        float fold = .65 + .19 * sin(3. * flow + 16. * x)
                          + .16 * sin(5. * flow - 12. * x);
        float fade = smoothstep(0., .09, down) * (1. - smoothstep(.62, 1., down));
        gl_FragColor = vec4(.65, .75, .89, strength * edge * fold * fade);
      }`}),e=new se(i,t);return e.renderOrder=-1,e}function Fd(i,t,e,n,{studio:s,assetBase:r}){let o=v0(null,{studio:s,lodDistance:1/0,assetBase:r}),a=new si(1,1),l=od(),c=iy(i,n),d=t.map(({engine:h,shape:u},f)=>{let m=o.raw({id:h.id,name:h.name,dev:h.developerId,colour:h.colour,shape:h.shape}),y=Ad(m,h,u==="heavy"),{outer:g,inner:p,bOuter:M,light:E,mats:x}=y.parts;for(let k of x)k.clippingPlanes=[e],ey(k);let _=qs(u,typeof innerWidth=="number"&&innerWidth<600),S=Ud(y,_.levels[0],e),A=l.make(y.parts,h),{trail:b,soot:T,padGlow:C,smoke:N}=A;Object.assign(C.material,Nd),b.material.fragmentShader=P0(b.material.fragmentShader),T.material.fragmentShader=P0(jx(T.material.fragmentShader)),N.renderOrder=-1;let F=sy(a),z=new Ce;z.add(b,T,C,N,F),i.add(z),g.material.fragmentShader=p.material.fragmentShader,g.material.blending=p.material.blending;for(let k of M)k.scale.copy(g.scale);let L=ty(_),V=[g,p,...M].map(k=>{let{height:Z,radius:U}=k.geometry.parameters,st=k===g?L.reach:k===p?L.reach/2:U/.95;return k.geometry.dispose(),k.geometry=Qx(st*le.flame.mouth,Z),k.scale.x=k.scale.z=1,k.position.y=L.low+le.flame.sink,k.material.fragmentShader=P0(Kx(k.material.fragmentShader)),{mesh:k,height:Z,length:k.scale.y}}),{intensity:$,distance:J}=E;E.layers.enable(1);let rt=new Ce;return rt.matrixAutoUpdate=!1,rt.add(y.root),i.add(rt),{ship:y,ink:S,fx:A,plume:z,vapour:F,pose({matrix:k,fire:Z,sy:U,foot:st,lift:ot,m:lt,vent:It,lamp:bt},q){rt.matrix.copy(k),rt.matrixWorldNeedsUpdate=!0,y.animate(q.clock+f*le.flame.beat),S.pose(q.zoom*q.k,k.elements[13]+lt.box.min.y*U);let Y=Math.min(1,Z),ct=st.y/U-k.elements[13]/U;for(let{mesh:ut,height:ht,length:dt}of V)ut.visible=Z>0,ut.scale.y=Math.min(dt*Z,Math.max(0,ut.position.y-ct)/ht),ut.material.uniforms.k.value*=Y;E.distance=J*U,E.intensity=$*U*U*Y,z.visible=Z>0||It>0,z.scale.setScalar(U);let mt=st.clone().divideScalar(U),et=k.elements[13]/U+y.parts.NOZZLE_Y,_t=($-.6)/1.4+Y*(1-ot)*.9,Ht=Math.max(.05,et-mt.y);l.pose(A,{ign:Y,lift:ot,fuel:_t,ny:et,len:Ht,pos:mt}),b.material.uniforms.t.value=T.material.uniforms.t.value=q.clock,b.visible=Z>0,Z||(T.visible=!1),C.material.opacity*=q.pad*(1-ot),bt>C.material.opacity&&(C.material.opacity=bt),bt&&C.scale.setScalar(Math.max(C.scale.x,3)),C.scale.y*=le.pool,N.material.opacity*=q.smoke,N.scale.x*=q.billow;let G=le.vapour;F.visible=It>0;let it=G.from-G.to+G.fall;F.scale.set(lt.width+G.aside,it,1),F.position.set(mt.x,k.elements[13]/U+G.from-it/2,mt.z),F.material.uniforms.phase.value=(q.clock/G.life+f*.37)*Math.PI*2,F.material.uniforms.strength.value=G.strength*Math.min(1.6,It)*(16/27),q.home&&(T.material.uniforms.k.value=Y,T.position.y=et+(T.position.y-et)*Y,T.scale.y*=Y,T.visible=T.visible&&Y>0,N.visible=N.visible&&Y>0)}}});return{vehicles:d,panel:c,illuminate(h,u,f){c.material.userData.away.value=u.rockets[0].sy,c.rotation.x=-u.tilt*Math.PI/2,c.material.map!==f&&(c.material.map=f,c.material.needsUpdate=!0),c.material.color.setScalar(u.metal*u.body),u.fire&&(u.camera.layers.set(1),h.render(i,u.camera),u.camera.layers.set(0))},waiting:h=>d.flatMap(({ship:u},f)=>u.dressed()[h]?[]:[t[f].name]),dispose(){for(let{ship:h,ink:u,plume:f}of d){for(let m of f.children)m.material.dispose();u.dispose(),h.dispose()}Rd(),a.dispose(),l.dispose(),c.material.dispose()}}}function Bd(i){let{canvas:t,size:e,theme:n}=i,s=Math.min(2,i.scale),r=yd(e),o={x:(i.deckRect.x-r.x)/r.k,y:(i.deckRect.y-r.y)/r.k,scale:i.deckRect.w/ee.w/r.k};if(Math.abs(i.deckRect.h/i.deckRect.w*ee.w-ee.h)>6)throw RangeError(`deckRect must have the shape of ${ee.w} x ${ee.h}`);let a=bd(i.models,i.costUnit);if(!a.some(F=>F.flies))throw Error("No model with ability, cost and time");let l=_d(a,o),c=new yl({canvas:t,alpha:!0,antialias:!0}),d=c.getContext();c.setPixelRatio(s),c.setSize(e.w,e.h,!1),c.localClippingEnabled=!0,c.autoClear=!1;let h=document.createElement("canvas"),u=t.getAttribute("style");getComputedStyle(t).position==="static"&&(t.style.position="relative"),t.style.width=e.w+"px",t.style.height=e.h+"px",Object.assign(h.style,{position:"absolute",left:t.offsetLeft+"px",top:t.offsetTop+"px",width:e.w+"px",height:e.h+"px",pointerEvents:"none"}),t.before(h);let f=new Ni,m=new on(new I(0,1,0),0),y=rd(f),studioLights=f.children.length,g=Ed(),p=Fd(f,l.models,m,g,{studio:y,assetBase:i.assetBase}),M=Td(c,f,p,g,r,s),E=Sd(h,l,r,s,i.language),x,_=!1,S;function A(F,z,view){
  let L = view ? settledFrame(l, F, z, view, r) : l.frame(F,z);
return L.body=1-(1-L.body)*le.veil[n],L.k=r.k,E.draw(L),L.camera=M.camera(L),m.constant=-L.rim,L.rockets.forEach((V,$)=>p.vehicles[$].pose(V,L)),M.render(L,x.texture(L.state,L.names)),L}function b(){E.clear(),c.setRenderTarget(null),c.clear()}let T=()=>new Promise(F=>{let z=setTimeout(F,le.assets.poll*1e3);S=()=>{clearTimeout(z),F()}});async function C(){let F=d.fenceSync(d.SYNC_GPU_COMMANDS_COMPLETE,0);d.flush();do await T();while(!_&&d.clientWaitSync(F,0,0)===d.TIMEOUT_EXPIRED);d.deleteSync(F)}async function N(){let{poll:F,limit:z}=le.assets;for(let V=0;V*F<z;V++){if(_||!p.waiting("hull").length&&!p.waiting("mark").length)return;await T()}let L=p.waiting("hull");if(L.length)throw Error("Rocket surface missing: "+L.join(", "))}
// Keep the renderer, lights, Deck textures, render targets and both canvases.
// Rebuild only the model-dependent objects, waiting for their surfaces before drawing.
async function replaceFleet(models) {
  const course = _d(bd(models, i.costUnit), o);
  p.dispose();
  for (const child of f.children.slice(studioLights)) f.remove(child);
  l = course;
  p = Fd(f, l.models, m, g, {studio:y, assetBase:i.assetBase});
  M.setFleet(p);
  await N();
  if (!_) E = Sd(h, l, r, s, i.language);
}
return{replaceFleet,renderer:c,async ready(){let F=await vd(i.deckPicture);if(_)return F.dispose();if(x=F,await N(),!_){x.warm(c);for(let z of[uo+le.back/2,Ri,2.4,.7,-.5])A(z);b(),await C()}},draw:A,clear:b,fade(F){t.style.opacity=h.style.opacity=F},boxes:F=>l.hulls(F).map(({x:z,y:L,w:V,h:$},J)=>({id:l.models[J].id,name:l.models[J].name,x:r.x+r.k*z,y:r.y+r.k*L,w:r.k*V,h:r.k*$})),dispose(){_||(_=!0,S?.(),p.dispose(),M.dispose(),x?.dispose(),g.dispose(),y.dispose(),c.dispose(),c.forceContextLoss(),h.remove(),u===null?t.removeAttribute("style"):t.setAttribute("style",u))}}}
// The film's last-resort position directly above a nose can intersect
// a neighbour in a dense or turned fleet. Keep successful placements and
// search outwards for free space for just the displaced score plates.
function separateNames(names, hulls, bounds) {
  const placed = hulls.map(Qh);
  for (const [index, name] of names.entries()) {
    const hull = hulls[index];
    const clear = rect => !placed.some(other => td(rect, other, 5));
    if (!clear(name) || name.y < 90) {
      let best = Infinity;
      const minX = bounds.left, maxX = bounds.right - name.w;
      for (let y = 90; y < bounds.bottom - name.h; y += 8) {
        const dy = Math.abs(y + name.h / 2 - hull.ny);
        if (dy > best) continue;
        for (let x = minX; x <= maxX; x += 8) {
          const distance = dy + Math.abs(x + name.w / 2 - hull.nx) * .6;
          if (distance >= best || !clear({ ...name, x, y })) continue;
          best = distance;
          Object.assign(name, { x, y, at: 0 });
        }
      }
    }
    placed.push(name);
  }
}

// Reuse the film's own rest projection, pose and collision solver. Space hulls
// in screen order after a turn (including equal prices), leaving their dotted
// endpoints at the measured cost/time. Never change the return trajectory.
function settledFrame(course, time, clock, {turn = 0, focus, left = 0}, viewport) {
  const inset = Math.max(0, (left - viewport.x) / viewport.k);
  const view = {turn, focus, scale: 1 - inset / Ai, offset: inset / Ai};
  const models = course.models;
  const seats = models.map(model => model.pad.seat);
  const project = () => course.frame(time, clock, view);
  let frame = project();
  if (!left && !turn && !focus && models.length < 10) return frame;
  try {
    for (let pass = 0; pass < 6; pass++) {
      const boxes = course.hulls(frame);
      const order = boxes.map((_, i) => i).sort((a,b) => boxes[a].nx - boxes[b].nx);
      const x = u => frame.project(frame.grid(u, 0))[0];
      const width = x(1) - x(0);
      let edge = x(0) + 8;
      const centers = order.map(i => {
        const box = boxes[i];
        const center = Math.max(edge + box.w / 2, box.nx);
        edge = center + box.w / 2 + 10;
        return center;
      });
      edge = x(1) - 8;
      let moved = false;
      for (let j = order.length - 1; j >= 0; j--) {
        const i = order[j], box = boxes[i];
        const center = Math.min(centers[j], edge - box.w / 2);
        edge = center - box.w / 2 - 10;
        const delta = center - box.nx;
        if (Math.abs(delta) < 0.5) continue;
        models[i].pad.seat += delta / width;
        moved = true;
      }
      if (!moved) break;
      frame = project();
    }
    frame.interactive = true;
    return frame;
  } finally {
    models.forEach((model, i) => { model.pad.seat = seats[i]; });
  }
}
function YM(i){let{theme:t="silver",language:e="en"}=i;if(!(t in le.veil))throw RangeError("Unknown theme: "+t);if(e!=="en"&&e!=="zh")throw RangeError("Unknown language: "+e);let n=i.reducedMotion??matchMedia("(prefers-reduced-motion: reduce)").matches,s=Bd({...i,theme:t,language:e,scale:i.scale??devicePixelRatio,assetBase:i.assetBase??new URL("./",import.meta.url).href}),r="loading",o=0,a=0,l=null,c=new Set,d=new Set,h=x=>[...x].forEach(_=>_()),u=x=>_=>(x.add(_),()=>x.delete(_));function f(x){cancelAnimationFrame(o);let _=++a,S,A=b=>{S??=b,x((b-S)/1e3)!==!1&&_===a&&(o=requestAnimationFrame(A))};o=requestAnimationFrame(A)}let m=co;function y(x,_){m=_,l=s.draw(x,_)}function g(){r="rest";let x=m;y(Ri,x),h(c)}function p(){r="home",l=null,h(d)}function M(x,_){r="fading",s.fade(1-x),f(S=>{let A=Math.min(1,S/le.fade);if(s.fade(x?A:1-A),!(A<1))return _(),!1})}let E=s.ready().then(()=>{if(r==="gone")throw Error("Launch flight disposed");r="home"});return E.catch(()=>{}),{ready:E,
async updateRest({models, ...view}) {
  if (r !== "rest") return;
  if (models) await s.replaceFleet(models);
  if (r === "rest") l = s.draw(Ri, m, view);
},
onSettled:u(c),onReturned:u(d),ignite(){if(r==="loading")throw Error("Launch flight is not ready");if(r==="home"){if(n)return y(Ri,Ri),M(1,g);r="flying",y(co,co),f(x=>{let _=co+x;if(_<Ri)return y(_,_);m=_,g()})}},skip(){r==="flying"&&g()},back(){if(r==="flying"||r==="rest"&&n)return M(0,()=>{s.clear(),s.fade(1),p()});if(r!=="rest")return;r="returning";let x=m;f(_=>{if(y(Math.min(w0,uo+_),x+_),!(uo+_<w0))return p(),!1})},rocketBoxes:()=>l?s.boxes(l):[],dispose(){r!=="gone"&&(r="gone",a++,cancelAnimationFrame(o),c.clear(),d.clear(),l=null,s.dispose())}}}export{YM as createLaunchFlight};
/*! Bundled license information:

three/build/three.core.js:
three/build/three.module.js:
  (**
   * @license
   * Copyright 2010-2026 Three.js Authors
   * SPDX-License-Identifier: MIT
   *)
*/
