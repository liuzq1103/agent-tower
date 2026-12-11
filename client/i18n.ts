import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import { createContext, useContext } from "react";
import { en, ko, ja, zh } from "../shared/messages";
import type { TowerSettings } from "../shared/tower-settings";

export const messages = defineTranslations({ resources: { en, ko, ja, zh } });
const english = defineTranslations({ resources: { en } });
// The translated dictionaries retain the keys and interpolation fields in the English dictionary.
const chinese = defineTranslations({ resources: { en: zh as unknown as typeof en } });
export const TowerLanguage = createContext<TowerSettings["language"]>("auto");

export function useTowerTranslation() {
  const language = useContext(TowerLanguage);
  return useTranslation(language === "zh" ? chinese : language === "en" ? english : messages);
}
