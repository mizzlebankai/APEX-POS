export type SellingUnit = {
  id: string;
  unit_name: string;
  unit_role: "single" | "pack";
  conversion_factor: number;
  price: number | string;
  barcode: string | null;
  is_default: boolean;
  allow_sale: boolean;
  position: number;
};

export type MixedInventoryItem = {
  product_id: string;
  sku: string;
  name: string;
  unit_price: number | string;
  average_cost: number | string;
  quantity_on_hand: number | string;
  base_unit_name: string;
  base_unit_short: string;
  reorder_level_base: number;
  allow_break_pack_sale: boolean;
  selling_units: SellingUnit[];
  product_barcodes: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseMixedInventoryItem(value: unknown): MixedInventoryItem {
  if (
    !isRecord(value) ||
    typeof value.product_id !== "string" ||
    typeof value.sku !== "string" ||
    typeof value.name !== "string" ||
    !Number.isFinite(Number(value.unit_price)) ||
    !Number.isFinite(Number(value.average_cost ?? 0)) ||
    !Number.isFinite(Number(value.quantity_on_hand))
  ) {
    throw new Error("Branch inventory contains an invalid product.");
  }

  const baseUnitName =
    typeof value.base_unit_name === "string" && value.base_unit_name.trim()
      ? value.base_unit_name
      : "unit";
  const baseUnitShort =
    typeof value.base_unit_short === "string" && value.base_unit_short.trim()
      ? value.base_unit_short
      : "ea";
  const rawUnits = Array.isArray(value.selling_units)
    ? value.selling_units
    : [];
  const sellingUnits = rawUnits.map((rawUnit): SellingUnit => {
    if (
      !isRecord(rawUnit) ||
      typeof rawUnit.id !== "string" ||
      typeof rawUnit.unit_name !== "string" ||
      !["single", "pack"].includes(String(rawUnit.unit_role)) ||
      !Number.isSafeInteger(Number(rawUnit.conversion_factor)) ||
      Number(rawUnit.conversion_factor) < 1 ||
      !Number.isFinite(Number(rawUnit.price)) ||
      typeof rawUnit.is_default !== "boolean" ||
      typeof rawUnit.allow_sale !== "boolean"
    ) {
      throw new Error("Branch inventory contains an invalid selling unit.");
    }
    const factor = Number(rawUnit.conversion_factor);
    if (
      (rawUnit.unit_role === "single" && factor !== 1) ||
      (rawUnit.unit_role === "pack" && factor < 2)
    ) {
      throw new Error("Branch inventory contains an invalid unit conversion.");
    }
    return {
      id: rawUnit.id,
      unit_name: rawUnit.unit_name,
      unit_role: rawUnit.unit_role as SellingUnit["unit_role"],
      conversion_factor: factor,
      price: rawUnit.price as number | string,
      barcode: typeof rawUnit.barcode === "string" ? rawUnit.barcode : null,
      is_default: rawUnit.is_default,
      allow_sale: rawUnit.allow_sale,
      position: Number.isSafeInteger(Number(rawUnit.position))
        ? Number(rawUnit.position)
        : 0,
    };
  });
  const productBarcodes = Array.isArray(value.product_barcodes)
    ? value.product_barcodes.filter(
        (barcode): barcode is string => typeof barcode === "string",
      )
    : [];
  const reorderLevel = Number(value.reorder_level_base ?? 5);
  if (!Number.isSafeInteger(reorderLevel) || reorderLevel < 0) {
    throw new Error("Branch inventory contains an invalid reorder level.");
  }

  return {
    product_id: value.product_id,
    sku: value.sku,
    name: value.name,
    unit_price: value.unit_price as number | string,
    average_cost: (value.average_cost ?? 0) as number | string,
    quantity_on_hand: value.quantity_on_hand as number | string,
    base_unit_name: baseUnitName,
    base_unit_short: baseUnitShort,
    reorder_level_base: reorderLevel,
    allow_break_pack_sale: value.allow_break_pack_sale === true,
    selling_units:
      sellingUnits.length > 0
        ? sellingUnits
        : [
            {
              id: "",
              unit_name: baseUnitName,
              unit_role: "single",
              conversion_factor: 1,
              price: value.unit_price as number | string,
              barcode: null,
              is_default: true,
              allow_sale: true,
              position: 0,
            },
          ],
    product_barcodes: productBarcodes,
  };
}

export function formatBaseStock(item: MixedInventoryItem, value = item.quantity_on_hand) {
  const baseQuantity = Math.max(0, Math.trunc(Number(value) || 0));
  const packUnit = item.selling_units
    .filter((unit) => unit.unit_role === "pack")
    .sort((left, right) => right.conversion_factor - left.conversion_factor)[0];
  const baseCount = `${baseQuantity.toLocaleString()} ${item.base_unit_short}`;
  if (!packUnit) return baseCount;
  const packs = Math.floor(baseQuantity / packUnit.conversion_factor);
  const singles = baseQuantity % packUnit.conversion_factor;
  return `${packs} ${packUnit.unit_name}${packs === 1 ? "" : "s"} + ${singles} ${item.base_unit_short} (${baseCount})`;
}

export function saleUnits(item: MixedInventoryItem) {
  return item.selling_units
    .filter((unit) => unit.allow_sale)
    .sort(
      (left, right) =>
        left.position - right.position ||
        left.conversion_factor - right.conversion_factor,
    );
}
