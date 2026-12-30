import { createContext, useContext } from "react";
import { stringsFor } from "./strings";

/** The words of the chosen language for everything inside the window. */
export const Words = createContext(stringsFor("en"));
export const useWords = () => useContext(Words);
