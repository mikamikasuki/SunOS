import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';
export default defineConfig({plugins:[react()],clearScreen:false,resolve:{dedupe:['react','react-dom','@xyflow/react']},server:{fs:{allow:[fileURLToPath(new URL('../..',import.meta.url))]}},build:{target:'es2022',outDir:'dist',emptyOutDir:true,sourcemap:false}});
