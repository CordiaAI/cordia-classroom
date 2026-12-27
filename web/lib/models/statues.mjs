// Museum statues (public/visuals/models/), each a scan of one surface: no parts, but named points on it with a fact each.
// Every fact and every line about the work comes from the pages in noteSource and credit.sourceUrl, read 2026-12-27; points
// are in the scene of the file. The scans are CC0, from the Smithsonian and SMK (National Gallery of Denmark).
const CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/';
const CHANGED = 'Cut from 150,000 to 100,000 triangles, color picture reduced to 2048 px, file compressed.';
const NMAH = 'https://americanhistory.si.edu/explore/exhibitions/george-washington-sculpture';
const NEWSDESK = 'https://si.edu/newsdesk/factsheets/horatio-greenough-s-george-washington';
const VERNON = 'https://www.mountvernon.org/library/digitalhistory/digital-encyclopedia/article/horatio-greenough';
const BUDDHA_RECORD = 'https://www.si.edu/object/3d/buddha-draped-robes-portraying-realms-existence:d8c62be8-4ebc-11ea-b77f-2e728ce88125';
const BUDDHA_GUIDE = 'https://asia.si.edu/education/educator-resources/encountering-religion-in-asian-art/explore-by-object/object/buddha-draped-in-robe-portraying-the-realm-of-desire';
const LINCOLN_RECORD = 'https://www.si.edu/object/npg_NPG.71.26';
const LINCOLN_BLOG = 'https://npg.si.edu/blog/lincoln-3-d';
const LINCOLN_3D = 'https://si.edu/object/3d/abraham-lincoln%3Ac02c239d-5ebf-4a7a-a368-e2288bbf4b31';
const LOUVRE = 'https://www.louvre.fr/en/explore/the-palace/ideal-greek-beauty';
const ARROW_3D = 'https://3d.si.edu/es/object/3d/old-arrow-maker%3A082c87e9-1fe0-4772-b4c6-fe6d59bd6e74';
const ARROW_STORY = 'https://artsandculture.google.com/story/edmonia-lewis-smithsonian-american-art-museum/xwVh3NKm3VagLg'; // by the museum
const ARROW_NCMA = 'https://learn.ncartmuseum.org/artwork/old-indian-arrowmaker-and-his-daughter';
const HOUDON = 'https://3d.si.edu/es/object/3d/george-washington:ff28cb3a-ad00-43b3-a928-fa61ab0a288f';
const SLAVE = 'https://americanart.si.edu/artwork/model-greek-slave-20060';
const SLAVE_3D = 'https://3d.si.edu/object/3d/model-greek-slave:8edffe56-c358-4c3a-a61f-019f615ccef0';

const STATUES = [
  {
    id: 'washington-greenough',
    name: 'George Washington, by Horatio Greenough',
    covers: "Greenough's 1840 seated marble of George Washington (the 'Enthroned Washington'): American neoclassical sculpture, the Zeus pose, its symbols. Not Houdon's Washington, not a portrait bust, not the Washington Monument.",
    file: '/visuals/models/washington-greenough.glb',
    surface: 'own',
    camera: [-0.3, 0.1, 1],
    work: {
      artist: 'Horatio Greenough (American, 1805–1852)', date: '1840', material: 'Marble', size: '345 x 259 x 210 cm',
      location: 'Smithsonian American Art Museum, 1910.10.3; on view at the National Museum of American History, Washington, DC',
      scanOf: 'The original statue', nudity: 'Bare chest',
    },
    spots: [
      { name: 'Raised right hand', at: [-967.1, 1635.2, -414.7], note: 'He raises his right hand toward the sky. The whole pose follows the lost statue of Zeus at Olympia by Phidias.', noteSource: [VERNON, NEWSDESK] },
      { name: 'Sword held out', at: [518.63, 285.61, -24.58], note: 'He offers the sword hilt first: Washington handing military power back to the people after the Revolution.', noteSource: [VERNON, NMAH] },
      { name: 'Bare chest and drapery', at: [-50.2, 704.2, -515.1], note: 'Showing Washington half-draped like an ancient god offended many Americans, and others found it funny.', noteSource: [VERNON] },
      { name: 'Sandals', at: [499, -1326.9, 1298], note: 'Greenough gave him sandals to match the ancient dress, an unconventional way to show a president.', noteSource: [NMAH] },
      { name: 'Infant Hercules', at: [874.2, -930, -859.6], note: 'This side of the chair shows Hercules saving himself and his brother Iphicles from a snake. It stands for courage.', noteSource: [NMAH, NEWSDESK] },
      { name: 'Apollo in his chariot', at: [-571.6, -920.4, -1035.1], note: 'This side of the chair shows Apollo driving his chariot. It stands for American enlightenment.', noteSource: [NMAH] },
      { name: 'Christopher Columbus', at: [729.1, -86.3, -1105.7], note: 'The small figure of Columbus stands for the Old World, paired with the American Indian on the other side.', noteSource: [NEWSDESK] },
      { name: 'American Indian', at: [-444.8, -58.2, -1105.1], note: 'This small figure stands for the New World, paired with Columbus on the other side.', noteSource: [NEWSDESK] },
      { name: 'Latin inscription', at: [158, -864.4, -1214.9], note: 'It says Greenough made this image as a great example of freedom, which will not last without freedom itself.', noteSource: [NMAH] },
    ],
    simplified: 'A scan of the real statue with fine surface detail reduced. The dark block under it is its base.',
    credit: { title: 'George Washington', author: 'Horatio Greenough; scan by the Smithsonian Institution', licence: 'CC0 1.0', licenceUrl: CC0, source: 'Smithsonian American Art Museum', sourceUrl: 'https://si.edu/object/3d/george-washington%3A789cf90a-4387-4ac1-9e96-c7d6a7b9d26f', changed: CHANGED },
  },
  {
    id: 'cosmic-buddha',
    name: 'Cosmic Buddha',
    covers: 'The limestone Buddha of about 550-577 in the Freer Gallery, whose robe is carved with the Buddhist realms of existence (Vairochana, Mount Sumeru). Chinese Buddhist sculpture. Its head and hands are missing; not a complete or a seated Buddha.',
    file: '/visuals/models/cosmic-buddha.glb',
    surface: 'own',
    camera: [0, 0, 1],
    work: {
      artist: 'Unknown', date: '550–577, Northern Qi dynasty', material: 'Limestone', size: '151 x 63 x 31 cm',
      location: 'National Museum of Asian Art (Freer Gallery of Art), Washington, DC, F1923.15; made in Anyang, Henan province, China',
      scanOf: 'The original sculpture', nudity: 'None',
    },
    spots: [
      { name: 'Missing right hand', at: [-271.6, 405.5, 87.3], note: 'The right hand has broken off. The square socket shows where it was fixed on.', noteSource: [BUDDHA_RECORD, BUDDHA_GUIDE] },
      { name: 'Missing left hand', at: [282.5, 255.2, 70.5], note: 'This hand is lost too. Similar sculptures of the time help scholars guess the gesture.', noteSource: [BUDDHA_RECORD] },
      { name: 'Buddha Shakyamuni', at: [11.2, 617.6, 55], note: 'The historical Buddha sits on a lotus, his right hand raised in a teaching gesture.', noteSource: [BUDDHA_RECORD] },
      { name: 'Summit of Mount Sumeru', at: [18, 498.2, 70], note: 'The top of Sumeru, the sacred mountain believed to connect heaven and earth.', noteSource: [BUDDHA_RECORD] },
      { name: 'Mount Sumeru', at: [-6.1, 395.7, 80.7], note: 'The mountain is carved as a pillar with two dragons, or naga, wrapped around it.', noteSource: [BUDDHA_GUIDE, BUDDHA_RECORD] },
      { name: 'Worn low relief', at: [-2.6, 75.2, 101.6], note: 'These edges are softer and more polished, largely because people took so many rubbings to record the carving.', noteSource: [BUDDHA_RECORD] },
      { name: 'Dragon Spirit King', at: [44, -333.6, 75.2], note: 'One of ten Spirit Kings. This row on the front also has the Fish, Wind, Lion, Fire and Pearl kings.', noteSource: [BUDDHA_RECORD] },
      { name: 'Hells above the hem', at: [-18.4, -541.5, 62.2], note: 'The lowest scenes, just above the hem, show the tortures of hell.', noteSource: [BUDDHA_RECORD, BUDDHA_GUIDE] },
    ],
    simplified: 'A scan of the real sculpture with fine surface detail reduced. The head and hands were already lost.',
    credit: { title: 'Buddha draped in robes portraying the Realms of Desire', author: 'Unknown sculptor; scan by the Smithsonian Institution', licence: 'CC0 1.0', licenceUrl: CC0, source: 'National Museum of Asian Art, Smithsonian Institution', sourceUrl: BUDDHA_RECORD, changed: CHANGED },
  },
  {
    id: 'lincoln-life-mask-1865',
    name: "Abraham Lincoln's life mask, 1865",
    covers: "The plaster life mask of Abraham Lincoln taken from his face by Clark Mills on February 11, 1865, near the end of the Civil War. Not the Lincoln Memorial statue, not a death mask, not Volk's 1860 mask.",
    file: '/visuals/models/lincoln-life-mask-1865.glb',
    surface: 'own',
    camera: [0.25, 0.05, 1],
    work: {
      artist: 'After Clark Mills (American, 1810–1883)', date: '1865, this cast made about 1917', material: 'Plaster', size: '17 x 20 x 30 cm',
      location: 'National Portrait Gallery, Washington, DC, NPG.71.26',
      scanOf: 'A plaster copy made about 1917 of the 1865 mask', nudity: 'None',
    },
    spots: [
      { name: 'Closed eyes', at: [36.8, -14.1, 57.6], note: 'This is not a death mask. Lincoln was alive when it was made, on February 11, 1865.', noteSource: [LINCOLN_RECORD] },
      { name: 'Hollow cheek', at: [-44.8, -68.5, 45.9], note: 'His face is much more gaunt than in the mask made in 1860. He turned 56 the day after this one was made.', noteSource: [LINCOLN_BLOG, LINCOLN_3D] },
      { name: 'Beard', at: [0, -138.9, 74.1], note: 'He grew the beard after the 1860 mask was made. Mills greased the whiskers before taking this one.', noteSource: [LINCOLN_BLOG, LINCOLN_3D] },
      { name: 'Cast from his face', at: [-1.5, 45.9, 62.5], note: 'The mold was taken from his own face about two months before his assassination, not carved by eye.', noteSource: [LINCOLN_RECORD, LINCOLN_BLOG] },
    ],
    simplified: 'A scan of a plaster copy made about 1917, not of the 1865 plaster. Turned upright from the way it was scanned.',
    credit: { title: 'Abraham Lincoln', author: 'after Clark Mills; scan by the Smithsonian Institution', licence: 'CC0 1.0', licenceUrl: CC0, source: 'National Portrait Gallery, Smithsonian Institution', sourceUrl: LINCOLN_3D, changed: `${CHANGED} Turned upright.` },
  },
  {
    id: 'venus-de-milo',
    name: 'Venus de Milo',
    covers: 'The Venus de Milo (Aphrodite of Milos), the armless Greek marble in the Louvre: Hellenistic sculpture, the goddess Aphrodite. Not any other Venus or Aphrodite.',
    file: '/visuals/models/venus-de-milo.glb',
    surface: 'plaster',
    camera: [0.15, 0.05, 1],
    notice: 'This statue is partly nude.',
    work: {
      artist: 'Unknown; a lost signature found with it is often read as Alexandros of Antioch', date: 'About 150–50 BCE; scholars differ', material: 'Original in Parian marble', size: 'About 204 cm tall',
      location: 'Original in the Louvre, Paris; this cast is in the Royal Cast Collection, SMK, Copenhagen, KAS434',
      scanOf: 'A plaster cast of the statue, not the marble itself', nudity: 'Bare to the hips',
    },
    spots: [
      { name: 'Head', at: [-0.0879, 1.8863, 0.2722], note: 'She is most likely Aphrodite, the goddess of love, whom the Romans called Venus.', noteSource: [LOUVRE] },
      { name: 'Missing right arm', at: [-0.2277, 1.4782, 0.1875], note: 'The arms were carved separately and attached. The Louvre gave up the idea of replacing them, for fear of changing the work.', noteSource: [LOUVRE] },
      { name: 'Missing left arm', at: [0.1371, 1.7877, -0.0133], note: 'A marble hand holding an apple was found nearby. It supports the idea that she is Aphrodite.', noteSource: [LOUVRE] },
      { name: 'Where two blocks meet', at: [-0.0556, 1.1379, 0.1493], note: 'Her body was carved in two parts, the bare upper half and the draped lower half. The folds at the hips hide the join.', noteSource: [LOUVRE, 'https://www.worldhistory.org/article/1377/disarming-aphrodite-rediscovering-the-venus-de-mil/'] },
      { name: 'Drapery', at: [-0.056, 0.6877, 0.1181], note: 'The heavy cloth seems to slip off her hips. It contrasts with the softness of her upper body.', noteSource: ['https://www.worldhistory.org/article/1377/disarming-aphrodite-rediscovering-the-venus-de-mil/'] },
    ],
    simplified: 'A scan of a plaster cast, with fine surface detail reduced. The color here is not from the scan.',
    credit: { title: 'Venus de Milo (Aphrodite of Milos)', author: 'SMK, National Gallery of Denmark', licence: 'CC0 1.0', licenceUrl: CC0, source: 'Royal Cast Collection, SMK', sourceUrl: 'https://zenodo.org/records/10318081', changed: 'Cut from 274,243 to about 100,000 triangles, file compressed.' },
  },
  {
    id: 'old-arrow-maker',
    name: 'Old Arrow Maker, by Edmonia Lewis',
    covers: "Edmonia Lewis's marble Old Arrow Maker (carved 1872), a father and his daughter Minnehaha from The Song of Hiawatha: Black and Indigenous American artists, American neoclassical sculpture. Not Lewis's Death of Cleopatra or Forever Free.",
    file: '/visuals/models/old-arrow-maker.glb',
    surface: 'own',
    camera: [-0.1, 0.1, 1],
    work: {
      artist: 'Edmonia Lewis (American, 1844–1907)', date: 'Modeled 1866, carved 1872', material: 'Marble', size: '55 x 35 x 34 cm',
      location: 'Smithsonian American Art Museum, Washington, DC, 1983.95.182',
      scanOf: 'The original marble; Lewis carved more than one version', nudity: 'None (bare chest)',
    },
    spots: [
      { name: 'The arrow maker', at: [0.1055, 0.435, 0.0245], note: "The father of Minnehaha in Longfellow's poem The Song of Hiawatha. He sits at the doorway of his wigwam, making arrowheads.", noteSource: [ARROW_STORY, ARROW_3D] },
      { name: 'Flint and arrow', at: [0.081, 0.2995, -0.0143], note: 'His hands are posed as if he is making arrowheads.', noteSource: ['https://smarthistory.org/?p=70715'] },
      { name: 'Minnehaha', at: [-0.0352, 0.3471, 0.0116], note: "The arrow maker's daughter. She and her father look up to greet Hiawatha, who has just arrived.", noteSource: [ARROW_STORY] },
      { name: 'Weaving', at: [-0.0546, 0.18, 0.0714], note: 'Minnehaha is plaiting a mat, a detail from the poem.', noteSource: [ARROW_NCMA, ARROW_STORY] },
      { name: 'Deer', at: [0.0263, 0.0622, 0.0942], note: 'Hiawatha brought this deer as a gift. It signals that he wants to marry Minnehaha.', noteSource: [ARROW_NCMA, ARROW_STORY] },
      { name: 'Moccasins', at: [0.0901, 0.0549, 0.122], note: 'These are Anishinaabe deer-hide moccasins, a hint of Native life. Lewis was Mississauga and African American, and her aunts raised her.', noteSource: ['https://new.artsmia.org/hearts-of-our-people-native-women-artists/hearts-of-our-people-audio-tour/edmonia-lewis'] },
    ],
    simplified: 'A scan of the real sculpture with fine surface detail reduced.',
    credit: { title: 'Old Arrow Maker', author: 'Edmonia Lewis; scan by the Smithsonian Institution', licence: 'CC0 1.0', licenceUrl: CC0, source: 'Smithsonian American Art Museum', sourceUrl: ARROW_3D, changed: CHANGED },
  },
  {
    id: 'washington-houdon',
    name: 'George Washington, by Jean-Antoine Houdon',
    covers: "Houdon's plaster portrait bust of George Washington, about 1786, based on a life mask: what Washington looked like, portrait busts. Not Houdon's full-length marble in Richmond, not Greenough's seated Washington.",
    file: '/visuals/models/washington-houdon.glb',
    surface: 'own',
    camera: [0.15, 0.05, 1],
    work: {
      artist: 'Jean-Antoine Houdon (French, 1741–1828)', date: 'About 1786', material: 'Plaster', size: '56 x 34 x 25 cm with its stand',
      location: 'National Portrait Gallery, Washington, DC, NPG.78.1',
      scanOf: 'The original plaster bust, one of several Houdon made', nudity: 'None',
    },
    spots: [
      { name: 'Face', at: [-490, 1139.8, 573.3], note: "It is based on a life mask that Houdon took from Washington's own face at Mount Vernon in October 1785.", noteSource: [HOUDON, 'https://www.mountvernon.org/george-washington/artwork/houdons-life-mask-of-george-washington'] },
      { name: 'Shoulders', at: [-601.6, 960.7, 491.7], note: 'The bust came out of a bigger job: a full-length marble statue for the Virginia State Capitol in Richmond.', noteSource: [HOUDON] },
      { name: 'Plaster', at: [-524.1, 778.5, 549.5], note: 'Houdon\'s life mask of Washington led to several plaster and terra-cotta busts, including this one.', noteSource: [HOUDON] },
    ],
    simplified: 'A scan of the real bust with fine surface detail reduced.',
    credit: { title: 'George Washington', author: 'Jean-Antoine Houdon; scan by the Smithsonian Institution', licence: 'CC0 1.0', licenceUrl: CC0, source: 'National Portrait Gallery, Smithsonian Institution', sourceUrl: HOUDON, changed: `${CHANGED} Turned upright.` },
  },
  {
    id: 'greek-slave-powers',
    name: 'Greek Slave, by Hiram Powers',
    covers: "Hiram Powers's Greek Slave (1843), the plaster model behind the marble versions: 19th-century American sculpture, the Greek War of Independence, art and abolition. Not an ancient Greek statue.",
    file: '/visuals/models/greek-slave-powers.glb',
    surface: 'own',
    camera: [0, 0.05, 1],
    notice: 'This statue is nude.',
    work: {
      artist: 'Hiram Powers (American, 1805–1873)', date: '1843', material: 'Plaster and metal pins', size: '169 x 55 x 47 cm',
      location: 'Smithsonian American Art Museum, Washington, DC, 1968.155.8',
      scanOf: "The plaster made in Powers's studio from his clay model, and used to carve the marble versions", nudity: 'Full',
    },
    spots: [
      { name: 'Lowered gaze', at: [0.264, 27.1598, 8.1047], note: 'A Greek woman captured by Ottoman forces in the War of Independence and put up for sale. Powers turned her gaze down to show her modesty.', noteSource: [SLAVE] },
      { name: 'Studs and pencil marks', at: [-0.79, 12.2, 6.26], note: 'Carvers measured from metal studs and small pencil marks on this plaster to copy the figure into marble. Six full-size marbles were made.', noteSource: [SLAVE_3D, SLAVE] },
      { name: 'Where the chains hung', at: [-2.5021, -4.7137, 5.9096], note: 'Powers hung real metal chains on this plaster instead of modeling them. They scraped the right thigh.', noteSource: [SLAVE] },
      { name: 'Cross', at: [-6.4365, -6.8729, -0.1061], note: 'The cross shows her Christian faith. A locket stands for someone she loves. Both are only roughly shaped here.', noteSource: [SLAVE] },
      { name: 'Fringed cloth', at: [-6.8516, -8.3203, -0.2231], note: 'The cloth over the post is one of the details that changes between the marble versions. Abolitionists used images of the statue for their cause.', noteSource: [SLAVE_3D, SLAVE] },
    ],
    simplified: 'A scan of the real plaster model with fine surface detail reduced. The finished marbles have carved chains, which this lacks.',
    credit: { title: 'Model of the Greek Slave', author: 'Hiram Powers; scan by the Smithsonian Institution', licence: 'CC0 1.0', licenceUrl: CC0, source: 'Smithsonian American Art Museum', sourceUrl: SLAVE_3D, changed: CHANGED },
  },
];

// The scan itself is one part, named by its file; asked for by the work's own name, with or without the artist.
export default STATUES.map(statue => ({ ...statue, parts: [{ node: statue.id, name: statue.name }], whole: ['Statue', 'Whole statue', statue.name.split(', by ')[0]] }));
