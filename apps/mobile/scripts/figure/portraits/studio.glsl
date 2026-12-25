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
    float along = az*101. + 4.*sin(q.y*.047+az*6.) + .03*q.y;
    if (style == 6) along = atan(q.z, q.y)*114. + .12*q.x;
    float w = 1.-smoothstep(1., 4., fwidth(along));
    float fleck = style == 3 || style == 8 ? .24 : .1;
    return c*(1. + fleck*(g-.5) + w*(.047*sin(along) + .04*sin(along*2.53)));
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
    if (p.y < -40. && dot(uFace[11],vec4(1)) > 0.) {
        float jaw = smoothstep(32., 92., p.z);
        float fuzz = grain(p*1.4);
        float bottom = smoothstep(-96.-22.*jaw,-84.-23.*jaw,p.y+fuzz*4.);
        color = mix(c, color, bottom);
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
    float cheek = exp(-dot((vec2(x,p.y)-vec2(45,-27))/vec2(23,18),
                           (vec2(x,p.y)-vec2(45,-27))/vec2(23,18)));
    color *= 1.+vec3(.045,-.04,-.035)*cheek;
    return color;
}

void main(){
    vec3 n = normalize(normal);
    if (n.z < 0.) n = -n;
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
    }
    vec3 l = normalize(vec3(-.52,.76,.64));
    float key = dot(n,l);
    float wrap = (.33+key)/1.33;
    float bounce = max(0., -n.y);
    vec3 diffuse = vec3(.67,.64,.64)+.42*max(0.,wrap)+.06*bounce;
    float rim = pow(1.-abs(n.z),3.) * max(0.,dot(n,normalize(vec3(1.,.42,-.5))));
    float shine = pow(max(0., dot(n,normalize(l+vec3(0,0,1)))),18.);
    float jaw = (1.-smoothstep(-128.,-83.,rest.y))*(1.-smoothstep(1.,68.,rest.z));
    if (material==0) diffuse *= 1.-.18*jaw*(1.-smoothstep(135.,195.,-rest.y));
    c = c*diffuse + vec3(1.,.88,.78)*shine*(material==1 ? .051 : .037)
        + vec3(.14,.15,.17)*rim;
    frag = vec4(c,1.);
}
