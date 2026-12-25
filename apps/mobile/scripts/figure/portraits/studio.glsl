// Proof lighting in camera space. The same shader and scale for each pair.
in vec3 point, normal, rest;
uniform int material, style;
uniform bool study;
uniform vec3 tint;
out vec4 frag;

float grain(vec3 p) {
    // Object space so the surface doesn't sparkle as the camera turns.
    vec3 q = floor(p);
    return fract(sin(dot(q, vec3(13.71, 71.91, 19.17))) * 3947.72);
}

vec3 hair(vec3 c) {
    vec3 q = rest - vec3(0, 10, -15);
    float az = atan(q.x, q.z);
    float g = grain(q * 1.3);
    if (style == 11) {
        float h = smoothstep(-56., 80., rest.y);
        float taper = smoothstep(-58.,-16.,rest.y);
        c = mix(tint, c, .37 + .26*taper + .33*h + .14*(g-.5));
        return c * (.81 + .38*g);
    }
    // Fine value variation under the locks. No texture atlas.
    float along = atan(q.z,q.y)*115. + .12*q.x;
    if (style==1 || style==4) {
        float pitch = style==1 ? .611 : .908;
        // Longitude about the tie axis runs from the temples to the knot.
        float turn = atan(q.x,dot(q.yz,vec2(sin(pitch),cos(pitch))));
        along = 76.*turn + 4.*sin(11.*turn + q.y*.019)+1.8*cos(23.*turn);
        return c*(1.+.08*(g-.5)+.009*sin(along));
    } else if (style==7 || style==10) {
        float swept = atan(q.z, q.y+30.)*97.;
        float ends = az*121.+5.*sin(q.y*.042+az*3.);
        along = mix(ends,swept,smoothstep(4.,92.,q.y));
    } else if (style==9 || style==0) {
        along = q.x*1.46 + .022*q.z;
    } else if (style==8 || style==3) {
        return c*(.82+.26*g+.12*grain(q*.29));
    }
    float w = 1.-smoothstep(1., 4., fwidth(along));
    return c*(1. + .11*(g-.5) + w*(.031*sin(along) + .025*sin(along*2.53)));
}

vec3 features(vec3 c, vec3 p) {
    // Reuse the stage's cubic paint. On the new sculpt, use the unedited
    // face coordinates for adhesion and keep the iris round across the lid.
    vec3 uv = (p+vec3(0,1680,50))*.001;
    if (study) {
        float a = mix(p.x/95., atan(p.x,p.z), smoothstep(36.,66.,abs(p.x)));
        uv.x = tan(a) * p.z*.001;
    }
    vec3 color = paint(c, uv, dFdx(uv.xy), dFdy(uv.xy));
    if (!study) return color;
    float x = abs(p.x);
    float nostril = length(vec2((x-8.7)*.56,p.y+48.-(x-9.)*.16));
    color = mix(color,color*vec3(.43,.29,.26),.72*(1.-smoothstep(.7,2.1,nostril)));
    if (p.y < -40. && dot(uFace[11],vec4(1)) > 0.) {
        float jaw = smoothstep(32., 92., p.z);
        float fuzz = grain(p*1.4);
        float bottom = smoothstep(-96.-22.*jaw,-84.-23.*jaw,p.y+fuzz*4.);
        color = mix(c, color, bottom);
        if (uFace[11].y>0. && uFace[11].z==0.) {
            float end = smoothstep(19.,26.,x)*(1.-smoothstep(27.,32.,x));
            color = mix(color,mix(c,uHairInk,.35),end*smoothstep(-85.,-80.,p.y)*(1.-smoothstep(-74.,-69.,p.y)));
        }
        float clear = smoothstep(29.,38., x) + smoothstep(11.,18., abs(p.y+73.));
        color *= 1.+.22*(fuzz-.5)*min(clear,1.)*bottom*(1.-smoothstep(-74.,-47.,p.y));
    }
    vec2 eye = vec2(x-uFace[0].x,p.y-uFace[0].y);
    float t = clamp(eye.x/uFace[0].z*.5+.5, 0., 1.);
    float high = cubic(uFace[1],t)+uFace[0].w;
    float low = cubic(uFace[2],t)-uFace[0].w;
    float edge = smoothstep(0., .22, t)*(1.-smoothstep(.8, 1., t));
    float crease = exp(-pow(abs((eye.y-high-2.)/3.4),2.))*edge;
    color *= 1.-vec3(.14,.19,.2)*crease;
    float d = length(eye-vec2(-.9,.35));
    if (d < uFace[4].x+.6 && eye.y<high-.65 && eye.y>low+.2) {
        float r = d/uFace[4].x;
        vec3 iris = uIris*(.88-.36*eye.y/6.+.12*grain(p*2.));
        iris *= 1.-.65*smoothstep(.78,1.,r);
        iris = mix(vec3(.055,.035,.04), iris, smoothstep(.42,.55,r));
        iris = mix(iris, vec3(1), 1.-smoothstep(.95,1.65,length(eye-vec2(-.9-2.*sign(p.x),2.2))));
        color = mix(iris,color,smoothstep(.89,1.08,r));
    }
    // Only the optional marks channel adds blush.
    float sclera = smoothstep(.68,.88,min(color.r,color.b));
    color *= 1.-.12*sclera*edge;
    return color;
}

void main(){
    vec3 n = normalize(normal);
    // A smoothed normal on a front triangle can point slightly past the
    // silhouette. Flipping that normal darkens the very top of the skull.
    if (material!=0 && n.z < 0.) n = -n;
    vec3 c = tint;
    if (material==0 && rest.z>5. && rest.y>-129. && rest.y<50.) {
        c = features(c, rest);
    } else if (material==1){
        c = study ? hair(uHairInk) : uHairInk;
    } else if (material==2){
        c = vec3(.19,.38,.39);
        if (study) c *= .94+.12*grain(rest*1.7);
    } else if (material==3){
        c = vec3(.11,.095,.10);
    } else if (material==4){
        c = vec3(.24,.37,.47);
    } else if (material==5){
        c = vec3(.14,.16,.21);
    }
    vec3 l = normalize(vec3(-.52,.76,.64));
    float key = dot(n,l);
    float wrap = (.33+key)/1.33;
    float bounce = max(0., -n.y);
    vec3 diffuse = vec3(.58,.56,.56)+.55*max(0.,wrap)+.04*bounce;
    float rim = pow(1.-abs(n.z),3.) * max(0.,dot(n,normalize(vec3(1.,.42,-.5))));
    float shine = pow(max(0., dot(n,normalize(l+vec3(0,0,1)))),18.);
    float jaw = (1.-smoothstep(-128.,-83.,rest.y))*(1.-smoothstep(1.,68.,rest.z));
    if (material==0) diffuse *= 1.-.18*jaw*(1.-smoothstep(135.,195.,-rest.y));
    c = c*diffuse + vec3(1.,.88,.78)*shine*(material==1 ? .051 : .037)
        + vec3(.14,.15,.17)*rim;
    frag = vec4(c,1.);
}
