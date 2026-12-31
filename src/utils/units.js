// [name, symbol, family, factor to base unit, aliases]
// Same family units can be converted. family "" = no conversion.
const RAW = [
  // Weight (base: gram)
  ['Microgram','mcg','w',0.000001,'micrograms'],
  ['Milligram','mg','w',0.001,'milligrams|mili gram|milli gram'],
  ['Gram','g','w',1,'grams|gm|gms'],
  ['Kilogram','kg','w',1000,'kilograms|kgs|kilo|kilos'],
  ['Quintal','qtl','w',100000,'quintals|kuintal'],
  ['Metric Ton','ton','w',1000000,'tonne|tonnes|tons|mt'],
  ['Pound','lb','w',453.59237,'pounds|lbs|paund'],
  ['Ounce','oz','w',28.349523,'ounces'],
  ['Troy Ounce','ozt','w',31.103477,'troy ounces'],
  ['Carat','ct','w',0.2,'carats|karat weight'],
  ['Ratti','ratti','w',0.1215,'rati|roti weight'],
  ['Ana','ana','w',0.729,'anna|aana'],
  ['Tola','tola','w',11.664,'tolas'],
  ['Bhori','bhori','w',11.664,'vori|bhari'],
  ['Chhatak','chk','w',58.32,'chatak|chhotak'],
  ['Seer','seer','w',933.1,'ser'],
  ['Maund','maund','w',37324,'mon|mond'],
  // Volume (base: ml)
  ['Milliliter','ml','v',1,'milliliters|millilitre|millilitres|mls|mili'],
  ['Centiliter','cl','v',10,'centilitre'],
  ['Liter','ltr','v',1000,'liters|litre|litres|ltrs|lt|l'],
  ['Kiloliter','kl','v',1000000,'kilolitre'],
  ['Fluid Ounce','floz','v',29.5735,'fl oz'],
  ['Pint','pt','v',473.176,'pints'],
  ['Quart','qt','v',946.353,'quarts'],
  ['Gallon','gal','v',3785.41,'gallons'],
  ['Cubic Feet','cft','v',28316.8,'cubic foot|cu ft|cuft'],
  ['Cubic Meter','cum','v',1000000,'cubic metre|cbm'],
  ['Brass','brass','v',2831685,''],
  // Length (base: meter)
  ['Millimeter','mm','l',0.001,'millimetre'],
  ['Centimeter','cm','l',0.01,'centimetre'],
  ['Inch','in','l',0.0254,'inches'],
  ['Feet','ft','l',0.3048,'foot|fit'],
  ['Running Feet','rft','l',0.3048,'running foot'],
  ['Yard','yd','l',0.9144,'yards|gaj|goj'],
  ['Meter','m','l',1,'metre|meters|metres|mtr'],
  ['Running Meter','rmt','l',1,'running metre'],
  ['Kilometer','km','l',1000,'kilometre|kms'],
  // Area (base: square meter). Katha and Bigha differ by region, so no conversion.
  ['Square Inch','sqin','a',0.00064516,'sq inch'],
  ['Square Feet','sqft','a',0.092903,'sq ft|square foot'],
  ['Square Yard','sqyd','a',0.836127,'sq yard'],
  ['Square Meter','sqm','a',1,'sq meter|sq m'],
  ['Decimal','dec','a',40.4686,'shatak|satak'],
  ['Acre','acre','a',4046.86,'acres'],
  ['Hectare','ha','a',10000,'hectares'],
  ['Katha','katha','',1,'kattha|cottah'],
  ['Bigha','bigha','',1,''],
  // Count (base: piece)
  ['Piece','pcs','c',1,'pieces|pc|pic|nos|unit|units|piss'],
  ['Pair','pr','c',2,'pairs|jora|jodi'],
  ['Dozen','dz','c',12,'dozens|doz|dzn'],
  ['Score','score','c',20,'kuri'],
  ['Gross','gross','c',144,''],
  ['Hundred','hundred','c',100,'shoto|saikra'],
  ['Thousand','thousand','c',1000,'hajar'],
];

// Packing, pharmacy and service units: [name, symbol, aliases]
const NO_CONVERSION = [
  ['Packet','pkt','packets|pack|packs|pyaket'],['Pouch','pouch','pouches'],['Sachet','sachet','sachets'],
  ['Box','box','boxes|baksho|dibba'],['Carton','ctn','cartons|peti'],['Case','case','cases'],
  ['Bag','bag','bags'],['Sack','sack','sacks|bosta|bori'],['Bottle','btl','bottles|botol'],
  ['Can','can','cans'],['Jar','jar','jars'],['Tin','tin','tins'],['Drum','drum','drums'],
  ['Barrel','bbl','barrels'],['Bucket','bkt','buckets|balti'],['Tub','tub','tubs'],['Tube','tube','tubes'],
  ['Cylinder','cyl','cylinders'],['Crate','crate','crates'],['Tray','tray','trays'],
  ['Bundle','bdl','bundles|bandil'],['Bunch','bunch','bunches|aati'],['Roll','roll','rolls'],
  ['Reel','reel','reels'],['Coil','coil','coils'],['Sheet','sheet','sheets'],['Ream','ream','reams|rim'],
  ['Bale','bale','bales'],['Pallet','pallet','pallets'],['Container','cont','containers'],
  ['Strip','strip','strips|patta'],['Tablet','tab','tablets'],['Capsule','cap','capsules'],
  ['Vial','vial','vials'],['Ampoule','amp','ampoules'],['Plate','plate','plates'],['Cup','cup','cups'],
  ['Glass','glass','glasses'],['Set','set','sets'],['Kit','kit','kits'],['Slice','slice','slices'],
  ['Block','block','blocks'],['Bar','bar','bars'],['Stick','stick','sticks'],['Cone','cone','cones'],
  ['Minute','min','minutes'],['Hour','hr','hours|ghanta'],['Day','day','days'],['Week','week','weeks'],
  ['Month','month','months'],['Year','year','years'],['Visit','visit','visits'],['Job','job','jobs'],
  ['Trip','trip','trips'],['Session','session','sessions'],['Person','person','persons|head'],
  ['Kilowatt Hour','kwh','electric unit'],
];

export const UNITS = [
  ...RAW.map(([name, symbol, family, factor, a]) => ({ name, symbol, family, factor, aliases: a })),
  ...NO_CONVERSION.map(([name, symbol, a]) => ({ name, symbol, family: '', factor: 1, aliases: a })),
];

export const UNIT_NAMES = UNITS.map((u) => u.name);

const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const INDEX = new Map();
UNITS.forEach((u) =>
  [u.name, u.symbol, ...u.aliases.split('|')].forEach((a) => a && INDEX.set(key(a), u))
);

export const findUnit = (raw) => INDEX.get(key(raw)) || null;

export const convertQty = (qty, from, to) => {
  const a = findUnit(from);
  const b = findUnit(to);
  if (!a || !b || !a.family || a.family !== b.family) return null;
  return Math.round(((qty * a.factor) / b.factor) * 1e6) / 1e6;
};

export const toStockQty = (item, unit) => {
  const qty = Number(item.quantity ?? item.qty ?? 0);
  return convertQty(qty, item.unit, unit) ?? qty;
};

export const stockQtyOf = (item) => Number(item.stockQty ?? item.quantity ?? 0);

// price per bill unit -> price per stock unit
export const perStockUnit = (item, price) => {
  const q = stockQtyOf(item);
  return q > 0 ? (Number(price || 0) * Number(item.quantity || 0)) / q : Number(price || 0);
};

