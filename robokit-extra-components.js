(() => {
  const componentNames = [
    'Cap nut',
    'S nut',
    'Support 5mm',
    'Support 7mm',
    'Support 10mm',
    'Support 15mm',
    'Support 20mm',
    'Support 25mm',
    'Support 35mm',
    'Support 40mm',
    'CPU guide',
    'Pin head',
    'Frame 3 hole',
    'Frame 4 hole',
    'Frame 5 hole',
    'Frame 8 hole',
    'Option frame',
    'Frame with battle weapon G',
    'Frame with battle weapon I',
    'Frame with battle weapon J',
    'Frame with battle weapon T',
    'Nut',
    'Bolt',
    'Special bolt',
    'Support 30mm',
    'L6x6',
    'S hook',
  ];
  const key = (kit, name) => `${String(kit || '').trim().toUpperCase()}|${String(name || '').trim().toLowerCase().replace(/\s+/g, ' ')}`;

  function augmentCatalog(inventory = [], componentLibrary = []) {
    const inventoryRows = [...inventory];
    const libraryRows = [...componentLibrary];
    const usedIds = new Set([...inventoryRows, ...libraryRows]
      .map((row) => String(row['Component ID'] || '').trim()).filter(Boolean));
    for (const [index, name] of componentNames.entries()) {
      const componentKey = key('ROBOKIT', name);
      const inventoryRow = inventoryRows.find((row) => key(row.Kit, row.Component || row.Item || row.item) === componentKey);
      const libraryRow = libraryRows.find((row) => key(row.Kit, row.Component || row.Item || row.item) === componentKey);
      if (inventoryRow && libraryRow) continue;

      let collision = index + 1;
      let componentId = String(inventoryRow?.['Component ID'] || libraryRow?.['Component ID'] || '');
      if (!componentId) {
        componentId = `RBK-EXTRA-${String(collision).padStart(4, '0')}`;
        while (usedIds.has(componentId)) {
          collision += 1;
          componentId = `RBK-EXTRA-${String(collision).padStart(4, '0')}`;
        }
      }
      if (!inventoryRow) {
        const row = {
          'Component ID': componentId,
          inventory_id: `INV-${componentId}`,
          Kit: 'ROBOKIT',
          Component: name,
          'Unit Price': '',
          Tier: '',
          'Total center qty': '',
          'Last counted': '',
          Notes: '',
        };
        for (let level = 1; level <= 8; level += 1) {
          row[`Lv${level}`] = '';
          row[`Lv${level} total`] = '';
        }
        inventoryRows.push(row);
      }
      if (!libraryRow) libraryRows.push({ 'Component ID': componentId, Kit: 'ROBOKIT', Component: name, 'Unit Price': '', Tier: '' });
      usedIds.add(componentId);
    }
    return { inventory: inventoryRows, componentLibrary: libraryRows };
  }

  const addToInventory = (inventory = [], componentLibrary = []) => augmentCatalog(inventory, componentLibrary).inventory;
  const addToComponentLibrary = (componentLibrary = [], inventory = []) => augmentCatalog(inventory, componentLibrary).componentLibrary;

  const api = Object.freeze({
    componentNames: Object.freeze(componentNames),
    augmentCatalog,
    addToInventory,
    addToComponentLibrary,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.ICCRobokitExtraComponents = api;
})();
