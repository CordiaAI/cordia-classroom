// The human skeleton and skull (public/visuals/models/, made by scripts/models). Every bone is its own part under its
// anatomical name, sides being the skeleton's own left and right. Counts and names checked against OpenStax Anatomy and
// Physiology 2e, chapters 7 and 8 (206 bones in an adult: 80 axial, 126 appendicular; the skull has 22).
const CREDIT = {
  title: 'Human Base Meshes', author: 'Paul Kotelevets and Tonatiuh de San Julián, Blender Studio', licence: 'CC0 1.0',
  licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', source: 'Blender Studio', sourceUrl: 'https://projects.blender.org/studio/asset-bundles',
  changed: 'Cut into separate named bones and simplified for the web.',
};
const SIDES = [['l', 'Left'], ['r', 'Right']];
const NTH = ['', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th', '11th', '12th'];
const FINGERS = ['', 'thumb', 'index finger', 'middle finger', 'ring finger', 'little finger'];
const TOES = ['', 'big toe', '2nd toe', '3rd toe', '4th toe', 'little toe'];
const both = (node, name, more = {}) => SIDES.map(([s, side]) => ({ node: `${node}-${s}`, name: `${side} ${name}`, ...more }));
const run = (from, to, make) => Array.from({ length: to - from + 1 }, (_, i) => make(from + i));

// Neighbouring bones of the skull take slightly different bone tones, so the sutures between them read.
const skull = [
  { node: 'frontal', name: 'Frontal bone', tone: 0 },
  ...both('parietal', 'parietal bone', { tone: 1 }),
  { node: 'occipital', name: 'Occipital bone', tone: 3 },
  ...both('temporal', 'temporal bone', { tone: 2 }),
  { node: 'sphenoid', name: 'Sphenoid bone', tone: 3 },
  { node: 'ethmoid', name: 'Ethmoid bone', tone: 1 },
  ...both('zygomatic', 'zygomatic bone', { tone: 1 }),
  ...both('maxilla', 'maxilla', { tone: 2 }),
  ...both('nasal', 'nasal bone', { tone: 3 }),
  ...both('lacrimal', 'lacrimal bone', { tone: 0 }),
  { node: 'vomer', name: 'Vomer', tone: 0 },
  { node: 'mandible', name: 'Mandible', tone: 0 },
  { node: 'teeth-upper', name: 'Upper teeth', tone: 'tooth' },
  { node: 'teeth-lower', name: 'Lower teeth', tone: 'tooth' },
];
const group = (name, parts) => parts.map(part => ({ ...part, group: name }));
const sided = make => SIDES.flatMap(([s, side]) => make(s, side));

const skeleton = [
  ...group('Skull', skull),
  ...group('Spine', [
    { node: 'c1', name: 'Atlas (C1 vertebra)' }, { node: 'c2', name: 'Axis (C2 vertebra)' },
    ...run(3, 7, i => ({ node: `c${i}`, name: `C${i} vertebra` })),
    ...run(1, 12, i => ({ node: `t${i}`, name: `T${i} vertebra` })),
    ...run(1, 5, i => ({ node: `l${i}`, name: `L${i} vertebra` })),
    { node: 'sacrum', name: 'Sacrum' }, { node: 'coccyx', name: 'Coccyx' },
    ...run(1, 4, i => ({ node: `disc-l${i}`, name: `L${i}–L${i + 1} disc`, tone: 'cartilage' })),
  ]),
  ...group('Rib cage', [
    { node: 'manubrium', name: 'Manubrium of the sternum' }, { node: 'sternum-body', name: 'Body of the sternum' },
    ...sided((s, side) => run(1, 12, i => ({ node: `rib${i}-${s}`, name: `${side} ${NTH[i]} rib` }))),
  ]),
  ...sided((s, side) => group(`${side} shoulder and arm`, [['clavicle', 'clavicle'], ['scapula', 'scapula'], ['humerus', 'humerus'], ['radius', 'radius'], ['ulna', 'ulna']].map(([node, name]) => ({ node: `${node}-${s}`, name: `${side} ${name}` })))),
  ...sided((s, side) => group(`${side} wrist and hand`, [
    ...['scaphoid', 'lunate', 'triquetrum', 'pisiform', 'trapezium', 'trapezoid', 'capitate', 'hamate'].map(name => ({ node: `${name}-${s}`, name: `${side} ${name}` })),
    ...run(1, 5, i => ({ node: `metacarpal${i}-${s}`, name: `${side} ${NTH[i]} metacarpal` })),
    ...run(1, 5, i => ['proximal', 'middle', 'distal'].filter(row => i > 1 || row !== 'middle').map(row => ({ node: `finger-${row}${i}-${s}`, name: `${side} ${FINGERS[i]} ${row} phalanx` }))).flat(),
  ])),
  ...group('Pelvis', both('hip', 'hip bone')),
  ...sided((s, side) => group(`${side} leg`, [['femur', 'femur'], ['patella', 'patella'], ['tibia', 'tibia'], ['fibula', 'fibula']].map(([node, name]) => ({ node: `${node}-${s}`, name: `${side} ${name}` })))),
  ...sided((s, side) => group(`${side} ankle and foot`, [
    ...[['talus', 'talus'], ['calcaneus', 'calcaneus'], ['navicular', 'navicular'], ['cuboid', 'cuboid'], ['cuneiform-medial', 'medial cuneiform'], ['cuneiform-intermediate', 'intermediate cuneiform'], ['cuneiform-lateral', 'lateral cuneiform']].map(([node, name]) => ({ node: `${node}-${s}`, name: `${side} ${name}` })),
    ...run(1, 5, i => ({ node: `metatarsal${i}-${s}`, name: `${side} ${NTH[i]} metatarsal` })),
    ...run(1, 5, i => ['proximal', 'middle', 'distal'].filter(row => i > 1 || row !== 'middle').map(row => ({ node: `toe-${row}${i}-${s}`, name: `${side} ${TOES[i]} ${row} phalanx` }))).flat(),
  ])),
];

const cranial = ['frontal', 'parietal-l', 'parietal-r', 'occipital', 'temporal-l', 'temporal-r', 'sphenoid', 'ethmoid'];
const skullKeys = ['frontal', 'mandible', 'parietal-l', 'maxilla-l', 'zygomatic-l', 'temporal-l', 'nasal-l', 'sphenoid', 'occipital', 'lacrimal-l', 'vomer', 'ethmoid'];
const hand = s => [`metacarpal1-${s}`, `scaphoid-${s}`, `lunate-${s}`, `capitate-${s}`, `hamate-${s}`, `trapezium-${s}`, `triquetrum-${s}`, `metacarpal3-${s}`, `finger-proximal3-${s}`, `finger-middle3-${s}`, `finger-distal3-${s}`, `trapezoid-${s}`];
const foot = s => [`calcaneus-${s}`, `talus-${s}`, `navicular-${s}`, `cuboid-${s}`, `metatarsal1-${s}`, `cuneiform-medial-${s}`, `toe-proximal1-${s}`, `toe-distal1-${s}`, `cuneiform-intermediate-${s}`, `cuneiform-lateral-${s}`, `metatarsal5-${s}`];

// Other usual names for some of the parts, by their nodes. "Left" or "Right" before a name keeps that side.
const ALSO = [
  [['sternum', 'breastbone'], /^(manubrium|sternum-body)$/], [['rib', 'ribs'], /^rib\d/], [['thorax', 'thoracic cage', 'ribcage', 'chest'], /^(rib\d|manubrium|sternum-body)/],
  [['true rib'], /^rib[1-7]-/], [['false rib'], /^rib([89]|1[0-2])-/], [['floating rib'], /^rib1[12]-/],
  [['vertebra', 'vertebrae'], /^[ctl]\d+$/], [['vertebral column', 'spinal column', 'backbone'], /^([ctl]\d+|sacrum|coccyx|disc-.*)$/],
  [['cervical vertebrae', 'cervical vertebra', 'cervical spine', 'neck'], /^c\d$/], [['thoracic vertebrae', 'thoracic vertebra', 'thoracic spine'], /^t\d+$/], [['lumbar vertebrae', 'lumbar vertebra', 'lumbar spine'], /^l\d$/],
  ...[['c', 'cervical', 7], ['t', 'thoracic', 12], ['l', 'lumbar', 5]].flatMap(([letter, region, count]) => run(1, count, i => [[`${NTH[i]} ${region} vertebra`], new RegExp(`^${letter}${i}$`)])),
  [['atlas', 'C1'], /^c1$/], [['axis', 'C2'], /^c2$/], [['tailbone'], /^coccyx$/], [['intervertebral disc', 'intervertebral discs', 'disc', 'lumbar disc'], /^disc-/],
  [['shoulder', 'shoulder girdle', 'pectoral girdle'], /^(clavicle|scapula)-/], [['collarbone', 'collar bone'], /^clavicle-/], [['shoulder blade', 'scapulae'], /^scapula-/],
  [['upper limb'], /^(clavicle|scapula|humerus|radius|ulna|scaphoid|lunate|triquetrum|pisiform|trapezium|trapezoid|capitate|hamate|metacarpal\d|finger-.*)-/], [['forearm', 'lower arm'], /^(radius|ulna)-/],
  [['carpal', 'carpals', 'carpal bone', 'wrist', 'wrist bone'], /^(scaphoid|lunate|triquetrum|pisiform|trapezium|trapezoid|capitate|hamate)-/],
  [['metacarpal', 'metacarpals', 'metacarpal bone'], /^metacarpal\d/], [['phalanx', 'phalanges'], /^(finger|toe)-/], [['finger', 'finger bone', 'finger phalanges', 'phalanges of the hand'], /^finger-/], [['toe', 'toe bone', 'toe phalanges', 'phalanges of the foot'], /^toe-/],
  ...['thumb', 'index finger', 'middle finger', 'ring finger', 'little finger'].map((name, i) => [[name], new RegExp(`^finger-\\w+${i + 1}-`)]), ...['big toe', '2nd toe', '3rd toe', '4th toe', 'little toe'].map((name, i) => [[name, ...(i === 4 ? ['5th toe'] : i ? [] : ['1st toe', 'great toe'])], new RegExp(`^toe-\\w+${i + 1}-`)]),
  ...['proximal', 'middle', 'distal'].map(row => [[`${row} phalanx`, `${row} phalanges`], new RegExp(`^(finger|toe)-${row}`)]),
  [['axial skeleton'], /^(frontal|parietal-.|occipital|temporal-.|sphenoid|ethmoid|zygomatic-.|maxilla-.|nasal-.|lacrimal-.|vomer|mandible|teeth-.*|[ctl]\d+|sacrum|coccyx|disc-.*|manubrium|sternum-body|rib\d+-.)$/],
  [['appendicular skeleton'], /^(clavicle|scapula|humerus|radius|ulna|scaphoid|lunate|triquetrum|pisiform|trapezium|trapezoid|capitate|hamate|metacarpal\d|finger-.*|hip|femur|patella|tibia|fibula|talus|calcaneus|navicular|cuboid|cuneiform-.*|metatarsal\d|toe-.*)-[lr]$/],
  [['humeri'], /^humerus-/], [['radii'], /^radius-/], [['ulnae'], /^ulna-/], [['femora'], /^femur-/], [['tibiae'], /^tibia-/], [['fibulae'], /^fibula-/],
  [['hip', 'pelvic bone', 'coxal bone', 'os coxae', 'pelvic girdle'], /^hip-/], [['thigh bone', 'thighbone', 'thigh'], /^femur-/], [['kneecap', 'knee cap', 'patellae'], /^patella-/], [['shin bone', 'shinbone', 'shin'], /^tibia-/], [['lower limb'], /^(femur|patella|tibia|fibula|talus|calcaneus|navicular|cuboid|cuneiform-.*|metatarsal\d|toe-.*)-/],
  [['tarsal', 'tarsals', 'tarsal bone', 'ankle'], /^(talus|calcaneus|navicular|cuboid|cuneiform-.*)-/], [['heel bone', 'heel'], /^calcaneus-/], [['cuneiform', 'cuneiform bone'], /^cuneiform-/], [['metatarsal', 'metatarsals', 'metatarsal bone'], /^metatarsal\d/], [['feet'], /^(talus|calcaneus|navicular|cuboid|cuneiform-.*|metatarsal\d|toe-.*)-/],
  [['cranium', 'cranial bone', 'braincase'], /^(frontal|parietal-.|occipital|temporal-.|sphenoid|ethmoid)$/], [['facial bone', 'facial skeleton', 'face'], /^(zygomatic-.|maxilla-.|nasal-.|lacrimal-.|vomer|mandible)$/],
  [['jaw', 'jawbone', 'lower jaw'], /^mandible$/], [['upper jaw', 'maxillae'], /^maxilla-/], [['cheekbone', 'cheek bone', 'zygoma'], /^zygomatic-/], [['teeth', 'tooth'], /^teeth-/],
  ...['frontal', 'parietal', 'temporal', 'occipital', 'sphenoid', 'ethmoid', 'zygomatic', 'nasal', 'lacrimal'].map(name => [[name], new RegExp(`^${name}(-|$)`)]),
].map(([names, nodes]) => ({ names, nodes }));

export default [
  {
    id: 'human-skeleton',
    name: 'Human skeleton',
    whole: ['Skeleton', 'Whole skeleton', 'Full skeleton'],
    also: ALSO,
    covers: 'the bones of the human body: the whole adult skeleton, one region of it, or a single bone from it. It shows bones only: no muscles, tendons, ligaments, joints in motion, nerves, organs or skin, and no labels on features within one bone',
    file: '/visuals/models/human-skeleton.glb',
    surface: 'bone',
    camera: [0.35, 0.05, 1],
    parts: skeleton,
    keys: ['frontal', 'sternum-body', 'femur-l', 'humerus-r', 'hip-r', 'tibia-l', 'mandible', 'clavicle-l', 'patella-r', 'fibula-r', 'radius-r', 'ulna-l', 'scapula-l', 'l3', 'sacrum', 'rib6-r', 'calcaneus-l'],
    // Small on the whole body: when every name asked for is in one of these (or in a view marked close), the view opens on it.
    regions: [{ name: 'Skull', groups: ['Skull'], close: true, camera: [0.75, 0.12, 1], keys: skullKeys }],
    views: [
      { name: 'Spine', groups: ['Spine'], camera: [1, 0.05, 0.45], keys: ['c1', 'c2', 'c7', 't1', 't6', 't12', 'l1', 'l5', 'sacrum', 'coccyx', 'disc-l3'] },
      { name: 'Rib cage', close: true, groups: ['Rib cage'], camera: [0.35, 0.05, 1], keys: ['manubrium', 'sternum-body', 'rib1-l', 'rib7-r', 'rib10-l', 'rib12-r', 'rib11-l', 'rib4-r'] },
      { name: 'Pelvis', close: true, groups: ['Pelvis'], nodes: ['sacrum', 'coccyx'], camera: [0.25, 0.3, 1], keys: ['hip-l', 'hip-r', 'sacrum', 'coccyx'] },
      ...SIDES.flatMap(([s, side]) => {
        const out = s === 'l' ? 1 : -1; // toward the outside of that limb
        return [
          { name: `${side} arm`, groups: [`${side} shoulder and arm`, `${side} wrist and hand`], camera: [out * 0.5, 0.05, 1], keys: [`humerus-${s}`, `radius-${s}`, `ulna-${s}`, `scapula-${s}`, `clavicle-${s}`, `capitate-${s}`, `metacarpal3-${s}`] },
          { name: `${side} hand`, close: true, groups: [`${side} wrist and hand`], camera: [out, 0.05, 0.12], keys: hand(s) },
          { name: `${side} leg`, groups: [`${side} leg`, `${side} ankle and foot`], camera: [out * 0.5, 0.05, 1], keys: [`femur-${s}`, `tibia-${s}`, `fibula-${s}`, `patella-${s}`, `talus-${s}`, `calcaneus-${s}`, `metatarsal1-${s}`] },
          { name: `${side} foot`, close: true, groups: [`${side} ankle and foot`], camera: [out * 0.75, 0.9, 0.6], keys: foot(s) },
        ];
      }),
    ],
    simplified: 'Leaves out the hyoid and the six tiny ear bones. The palatine bones and inferior nasal conchae are part of the maxillae here, the ribs include their cartilage (the 10th rib’s is drawn reaching the sternum, when in a body it joins the cartilage of the rib above), the body of the sternum includes the xiphoid process, and only the discs between the lumbar vertebrae are shown.',
    credit: CREDIT,
  },
  {
    id: 'human-skull',
    name: 'Human skull',
    whole: ['Skull', 'Whole skull', 'Head'],
    also: ALSO,
    covers: 'the bones of the human skull (cranium, face, jaw, eye sockets and teeth) in finer detail than the skeleton, or one bone of it. It shows bones only: no brain, muscles, nerves or skin, and no labels on features within one bone',
    file: '/visuals/models/human-skull.glb',
    surface: 'bone',
    camera: [0.75, 0.12, 1],
    parts: skull.map(part => ({ ...part, group: cranial.includes(part.node) ? 'Cranium' : part.node.startsWith('teeth') ? 'Teeth' : 'Face' })),
    keys: skullKeys,
    simplified: 'The palatine bones and inferior nasal conchae are part of the maxillae here, the borders between bones are drawn smoother than real sutures, and there are 28 teeth, without wisdom teeth.',
    credit: { ...CREDIT },
  },
];
