"use client";
import { createContext, useContext } from "react";

export const MeContext = createContext<any>(null);
export const useMe = () => useContext(MeContext);
