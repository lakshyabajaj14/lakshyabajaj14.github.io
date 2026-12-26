// Interactive viewer for the 6-DoF arm.
// Units: millimetres and radians. Each STL is already in its own MDH (Craig) link frame.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

const RAD = Math.PI / 180;
// [a(i-1), alpha(i-1), d(i)] and joint limits in degrees (report, Table 4)
const MDH = [[0, 0, 320], [120, -90, 0], [400, 0, 0], [60, -90, 380], [0, 90, 0], [0, -90, 90]];
const LIMITS = [[-170, 170], [-190, 10], [-100, 75], [-180, 180], [-105, 105], [-180, 180]];
const TOOL = 150;
const HOME = [0, -90, 0, 0, 0, 0].map(v => v * RAD);

const $ = id => document.getElementById(id);

// ---------------------------------------------------------------- kinematics
const linkTransform = (i, theta) => {
    const [a, alphaDeg, d] = MDH[i];
    const ca = Math.round(Math.cos(alphaDeg * RAD)), sa = Math.round(Math.sin(alphaDeg * RAD));
    const c = Math.cos(theta), s = Math.sin(theta);
    return new THREE.Matrix4().set(
        c, -s, 0, a,
        s * ca, c * ca, -sa, -d * sa,
        s * sa, c * sa, ca, d * ca,
        0, 0, 0, 1);
};

// Frames 0..7 in the base frame
const forward = q => {
    const T = [new THREE.Matrix4()];
    q.forEach((theta, i) => T.push(T[i].clone().multiply(linkTransform(i, theta))));
    T.push(T[6].clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, TOOL)));
    return T;
};

// Geometric Jacobian at the tool centre point, angular rows first
const jacobian = T => {
    const p = new THREE.Vector3().setFromMatrixPosition(T[7]);
    const J = Array.from({ length: 6 }, () => new Array(6));
    for (let i = 0; i < 6; i++) {
        const z = new THREE.Vector3().setFromMatrixColumn(T[i + 1], 2);
        const v = z.clone().cross(p.clone().sub(new THREE.Vector3().setFromMatrixPosition(T[i + 1])));
        [z.x, z.y, z.z, v.x, v.y, v.z].forEach((x, r) => { J[r][i] = x; });
    }
    return J;
};

const determinant = M => {
    const A = M.map(r => r.slice());
    let det = 1;
    for (let c = 0; c < 6; c++) {
        let p = c;
        for (let r = c + 1; r < 6; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
        if (Math.abs(A[p][c]) < 1e-12) return 0;
        if (p !== c) { [A[p], A[c]] = [A[c], A[p]]; det = -det; }
        det *= A[c][c];
        for (let r = c + 1; r < 6; r++) {
            const f = A[r][c] / A[c][c];
            for (let k = c; k < 6; k++) A[r][k] -= f * A[c][k];
        }
    }
    return det;
};

// Closed-form IK for the tool pointing straight down, as on the report's paths
const inverseDown = (x, y, z) => {
    const L2 = 400, L3 = Math.hypot(60, 380), beta = Math.atan2(380, 60);
    const px = Math.hypot(x, y) - 120, pz = z + 90 + TOOL - 320;
    const elbow = Math.acos((px * px + pz * pz - L2 * L2 - L3 * L3) / (2 * L2 * L3));
    const q1 = Math.atan2(y, x);
    const q2 = Math.atan2(-pz, px) - Math.atan2(L3 * Math.sin(elbow), L2 + L3 * Math.cos(elbow));
    const q3 = elbow - beta;
    return [q1, q2, q3, 0, -(q2 + q3), q1];
};

// ---------------------------------------------------------------- tool paths (report, section 5)
const quintic = u => u * u * u * (10 - 15 * u + 6 * u * u);
const corners = [[420, -80], [580, -80], [580, 80], [420, 80], [420, -80]];
const PATHS = {
    circle: { segments: 1, time: 8, at: (k, s) => [500 + 100 * Math.cos(2 * Math.PI * s), 100 * Math.sin(2 * Math.PI * s)] },
    square: { segments: 4, time: 3, at: (k, s) => [0, 1].map(j => corners[k][j] + s * (corners[k + 1][j] - corners[k][j])) },
    sine: { segments: 1, time: 8, at: (k, s) => [500 + 60 * Math.sin(4 * Math.PI * s), -150 + 300 * s] }
};
const PLANE = 300;

window.arm = { forward, jacobian, determinant, inverseDown, PATHS, LIMITS };   // for checking against the report

// ---------------------------------------------------------------- scene
const stage = $('stage');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
stage.appendChild(renderer.domElement);
renderer.domElement.setAttribute('role', 'img');
renderer.domElement.setAttribute('aria-label', '3D model of the 6-DoF robot arm. Drag to rotate, scroll to zoom.');

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, 1, 10, 12000);
camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.minDistance = 500;
controls.maxDistance = 5000;
controls.maxPolarAngle = Math.PI * 0.55;

scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8478, 1.7));
const key = new THREE.DirectionalLight(0xffffff, 2.2);
key.position.set(900, -1200, 1800);
const fill = new THREE.DirectionalLight(0xffffff, 0.7);
fill.position.set(-1000, 900, 700);
scene.add(key, fill);

let grid;
const edgeMaterial = new THREE.LineBasicMaterial();
const traceMaterial = new THREE.PointsMaterial({ size: 11 });   // dense points read as a thick line
const ghostMaterial = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.55 });
const cloudMaterial = new THREE.PointsMaterial({ size: 11, transparent: true, opacity: 0.45 });
const accentMaterial = new THREE.MeshStandardMaterial({ roughness: 0.55 });
const lightMaterial = new THREE.MeshStandardMaterial({ roughness: 0.6 });
const darkMaterial = new THREE.MeshStandardMaterial({ roughness: 0.6 });
const LINK_MATERIALS = [darkMaterial, accentMaterial, lightMaterial, accentMaterial, lightMaterial, darkMaterial, accentMaterial, darkMaterial];

const applyTheme = () => {
    let theme;
    try {
        theme = window.parent !== window ? window.parent.document.documentElement.getAttribute('data-theme') : localStorage.getItem('theme');
    } catch (e) { /* storage or parent unavailable: light */ }
    const dark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    scene.background = new THREE.Color(dark ? 0x0B2038 : 0xFBF9F3);
    edgeMaterial.color.set(dark ? 0x06121f : 0x15181D);
    accentMaterial.color.set(dark ? 0xFF7A45 : 0xF0531C);
    lightMaterial.color.set(dark ? 0xDCE6F0 : 0xE4DDCB);
    darkMaterial.color.set(dark ? 0x6F8CAB : 0x59616C);
    traceMaterial.color.set(dark ? 0x7FC4FF : 0x1F4E79);
    ghostMaterial.color.copy(traceMaterial.color);
    cloudMaterial.color.copy(traceMaterial.color);
    if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
    grid = new THREE.GridHelper(2400, 24, dark ? 0x3a628c : 0xBDB59F, dark ? 0x1b3a5c : 0xDDD6C4);
    grid.rotation.x = Math.PI / 2;
    grid.position.z = -1;
    scene.add(grid);
};
applyTheme();
try {
    new MutationObserver(applyTheme).observe(window.parent.document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
} catch (e) { /* not embedded on the same origin */ }

// links[i] sits on MDH frame i
const links = Array.from({ length: 8 }, () => {
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;
    const axes = new THREE.AxesHelper(110);
    axes.material.depthTest = false;
    axes.renderOrder = 5;
    axes.visible = false;
    axes.name = 'axes';
    group.add(axes);
    scene.add(group);
    return group;
});

// ---------------------------------------------------------------- state + readout
let q = HOME.slice();
let frames;
const sliders = [];

const setJoints = next => {
    q = next;
    frames = forward(q);
    frames.forEach((T, i) => { links[i].matrix.copy(T); links[i].matrixWorldNeedsUpdate = true; });
    const p = new THREE.Vector3().setFromMatrixPosition(frames[7]);
    const det = determinant(jacobian(frames));
    const state = Math.abs(det) < 1e4 ? 'singular' : Math.abs(det) < 5e6 ? 'near singular' : 'full rank';
    const f = v => v.toFixed(0).padStart(5);
    $('read').innerHTML = `TCP mm  <b>${f(p.x)} ${f(p.y)} ${f(p.z)}</b>\ndet(J)  <b>${Math.abs(det) < 1e4 ? '0' : det.toExponential(2)}</b>\nJ       <b>${state}</b>`;
    sliders.forEach(({ input, output }, i) => {
        const deg = q[i] / RAD;
        if (document.activeElement !== input || motion) input.value = deg;
        output.textContent = `${deg.toFixed(0)}°`;
    });
};

LIMITS.forEach(([lo, hi], i) => {
    const label = document.createElement('label');
    const name = document.createElement('span');
    name.textContent = `J${i + 1}`;
    const input = Object.assign(document.createElement('input'), { type: 'range', min: lo, max: hi, step: 0.5 });
    const output = document.createElement('output');
    label.append(name, input, output);
    $('joints').appendChild(label);
    input.addEventListener('input', () => {
        stop();
        const next = q.slice();
        next[i] = Number(input.value) * RAD;
        setJoints(next);
    });
    sliders.push({ input, output });
});

// ---------------------------------------------------------------- motion
let motion = null;
let ghost = null;
let trace = null;
const TRACE_MAX = 2000;

const clearPath = () => {
    [ghost, trace].forEach(o => { if (o) { scene.remove(o); o.geometry.dispose(); } });
    ghost = trace = null;
};
const markActive = name => document.querySelectorAll('[data-path]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.path === name)));
const stop = () => { motion = null; markActive(null); };

const moveTo = (target, then) => {
    const from = q.slice();
    const time = Math.max(0.4, Math.max(...from.map((v, i) => Math.abs(target[i] - v))) / (70 * RAD));
    motion = { t: 0, step(t) {
        const s = quintic(Math.min(t / time, 1));
        setJoints(from.map((v, i) => v + s * (target[i] - v)));
        if (t >= time) { motion = null; if (then) then(); }
    } };
};

const pathPoint = (path, t) => {
    const k = Math.min(Math.floor(t / path.time), path.segments - 1);
    return path.at(k, quintic(Math.min((t - k * path.time) / path.time, 1)));
};

const startPath = name => {
    const path = PATHS[name];
    const total = path.segments * path.time;
    clearPath();
    markActive(name);
    const pts = [];
    for (let k = 0; k < path.segments; k++) for (let i = 0; i <= 100; i++) pts.push(new THREE.Vector3(...path.at(k, i / 100), PLANE));
    ghost = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), ghostMaterial);
    scene.add(ghost);

    const run = () => {
        if (trace) { scene.remove(trace); trace.geometry.dispose(); }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRACE_MAX * 3), 3));
        geometry.setDrawRange(0, 0);
        trace = new THREE.Points(geometry, traceMaterial);
        trace.frustumCulled = false;
        scene.add(trace);
        let count = 0;
        motion = { t: 0, step(t) {
            setJoints(inverseDown(...pathPoint(path, Math.min(t, total)), PLANE));
            if (count < TRACE_MAX) {
                // Drawn from forward kinematics, so the trace is what the arm really does
                const p = new THREE.Vector3().setFromMatrixPosition(frames[7]);
                geometry.attributes.position.setXYZ(count++, p.x, p.y, p.z);
                geometry.attributes.position.needsUpdate = true;
                geometry.setDrawRange(0, count);
            }
            if (t >= total + 0.8) moveTo(inverseDown(...path.at(0, 0), PLANE), run);
        } };
    };
    moveTo(inverseDown(...path.at(0, 0), PLANE), run);
};

document.querySelectorAll('[data-path]').forEach(b => b.addEventListener('click', () => startPath(b.dataset.path)));
document.querySelector('[data-pose]').addEventListener('click', () => { stop(); clearPath(); moveTo(HOME); });

// ---------------------------------------------------------------- toggles
const toggle = (id, fn) => $(id).addEventListener('click', () => {
    const on = $(id).getAttribute('aria-pressed') !== 'true';
    $(id).setAttribute('aria-pressed', String(on));
    fn(on);
});
toggle('t-joints', on => { $('joints').hidden = !on; });
toggle('t-frames', on => links.forEach(g => { g.getObjectByName('axes').visible = on; }));

let cloud;
toggle('t-cloud', on => {
    if (!cloud) {
        const n = 12000, positions = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
            const T = forward(LIMITS.map(([lo, hi]) => (lo + Math.random() * (hi - lo)) * RAD));
            positions.set([T[7].elements[12], T[7].elements[13], T[7].elements[14]], i * 3);
        }
        cloud = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3)), cloudMaterial);
        scene.add(cloud);
    }
    cloud.visible = on;
    view(on ? 1.75 : 1);
});

// ---------------------------------------------------------------- view + loop
const view = (k = 1) => {
    const narrow = Math.max(1, 1.25 / camera.aspect);
    controls.target.set(300, 0, 410);
    camera.position.set(300 + 1250 * k * narrow, -1500 * k * narrow, 410 + 620 * k * narrow);
    controls.update();
};
const resize = () => {
    const { clientWidth: w, clientHeight: h } = stage;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
};
new ResizeObserver(resize).observe(stage);
resize();
view();
setJoints(q);

window.addEventListener('keydown', e => {
    // Let Escape close the surrounding dialog even when focus is inside this frame
    if (e.key === 'Escape' && window.parent !== window) {
        try { window.parent.dispatchEvent(new window.parent.KeyboardEvent('keydown', { key: 'Escape' })); } catch (err) { /* cross-origin */ }
    }
});

const clock = new THREE.Clock();
const loop = () => {
    const dt = Math.min(clock.getDelta(), 0.05);
    if (motion) { const m = motion; m.t += dt; m.step(m.t); }
    controls.update();
    renderer.render(scene, camera);
};

const loader = new STLLoader();
Promise.all(links.map((group, i) => loader.loadAsync(`meshes/link${i}.stl`).then(geometry => {
    group.add(new THREE.Mesh(geometry, LINK_MATERIALS[i]));
    group.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 28), edgeMaterial));
}))).then(() => {
    window.armReady = true;
    $('msg').remove();
    renderer.setAnimationLoop(loop);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) startPath('circle');
}).catch(() => { $('msg').textContent = 'The 3D model could not load. See the gallery images instead.'; });
