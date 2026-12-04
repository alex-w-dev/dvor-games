import type { ArmyColorId } from "./types";

export type ArmyColor = {
  id: ArmyColorId;
  label: string;
  fill: string;
  stroke: string;
};

export const ARMY_COLORS: ArmyColor[] = [
  { id: "red", label: "Красный", fill: "#c0392b", stroke: "#7b1e15" },
  { id: "blue", label: "Синий", fill: "#2980b9", stroke: "#1a5270" },
  { id: "teal", label: "Бирюзовый", fill: "#1abc9c", stroke: "#0e6655" },
  { id: "purple", label: "Фиолетовый", fill: "#8e44ad", stroke: "#5b2c6f" },
  { id: "yellow", label: "Жёлтый", fill: "#f1c40f", stroke: "#9a7b0a" },
  { id: "orange", label: "Оранжевый", fill: "#e67e22", stroke: "#935116" },
  { id: "green", label: "Зелёный", fill: "#27ae60", stroke: "#196f3d" },
  { id: "pink", label: "Розовый", fill: "#e84393", stroke: "#922b5e" },
];

export const ARMY_COLOR_IDS: ArmyColorId[] = ARMY_COLORS.map((c) => c.id);

export function getArmyColor(id: string): ArmyColor {
  return ARMY_COLORS.find((c) => c.id === id) ?? ARMY_COLORS[0];
}

export function isArmyColorId(value: unknown): value is ArmyColorId {
  return typeof value === "string" && ARMY_COLOR_IDS.includes(value as ArmyColorId);
}
