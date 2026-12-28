// Páginas CMS casi idénticas (97-99% del mismo texto, medido el 28 dic 2026) que competían entre sí en
// Google: se mandan (301) a UNA por tema y ciudad. Se queda la que mejor responde a la búsqueda y ya
// tenía resultados en Search Console. Las de Puebla están en puebla-hub.cjs. Para deshacer una, se
// quita de aquí y se corre `node scripts/build-cms.cjs`.
const GRUPOS = {
  376: [285, 375, 377, 378, 379, 382],                          // tienda / artículos para fiesta CDMX
  320: [287, 316, 318, 319, 321, 355, 358],                     // tienda / artículos para fiesta Querétaro
  351: [291, 329, 330, 352, 354],                               // mayoreo México
  309: [288, 293, 307, 308, 311, 331, 390, 391, 392, 393, 394], // batucada CDMX
  290: [349, 366, 367, 369, 370, 371],                          // batucada (general)
  310: [372, 409],                                              // batucada para boda
  297: [298, 350, 363, 364],                                    // fiesta neón (general)
  410: [299, 301, 306, 380],                                    // neón CDMX
  374: [333, 334, 335, 337, 338],                               // sombreros de hule espuma
  373: [336],                                                   // sombreros locos (general)
  332: [314],                                                   // sombreros CDMX
  284: [344, 345],                                              // batucada Atizapán
  339: [340, 341, 343, 346],                                    // neón Atizapán
  280: [342]                                                    // boda Atizapán
};
const CONSOLIDAR_GENERAL = {};
for (const [destino, ids] of Object.entries(GRUPOS)) for (const id of ids) CONSOLIDAR_GENERAL[id] = Number(destino);
module.exports = { GRUPOS, CONSOLIDAR_GENERAL };
