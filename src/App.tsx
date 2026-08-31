import React, { useState } from 'react';
import { Upload, Image as ImageIcon, Download, Maximize2, Loader2, LayoutGrid, Columns, X, SplitSquareHorizontal, RefreshCcw } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

const PROMPT_TEMPLATE = `You are a professional 3D modeler referencing this object.
Task: Create a precise ORTHOGRAPHIC views for 3D modeling.

Key Instructions:
1. View Direction:
   - LEFT PROFILE: Object facing completely LEFT. Only left side visible.
   - RIGHT PROFILE: Object facing completely RIGHT. Only right side visible.
   - BACK VIEW: Object facing AWAY from camera.
   - FRONT VIEW: Object facing TOWARD camera.
2. Layout: Arrange these 4 views in a strict 2x2 grid.
3. Framing: Full body, centered, 1:1 aspect ratio for each view. The entire object must fit within the frame.
4. Cleanliness: NO BACKGROUND NOISE. Solid white background.
5. Fidelity: Maintain 100% consistency with the reference design.

Description: {description}`;

const splitImage = (imageUrl: string, rows: number, cols: number): Promise<string[]> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error("Could not get canvas context"));
        return;
      }
      
      const tileWidth = img.width / cols;
      const tileHeight = img.height / rows;
      const tiles: string[] = [];
      
      canvas.width = tileWidth;
      canvas.height = tileHeight;
      
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          ctx.clearRect(0, 0, tileWidth, tileHeight);
          ctx.drawImage(
            img,
            c * tileWidth, r * tileHeight, tileWidth, tileHeight,
            0, 0, tileWidth, tileHeight
          );
          tiles.push(canvas.toDataURL('image/png'));
        }
      }
      resolve(tiles);
    };
    img.onerror = reject;
    img.src = imageUrl;
  });
};

const generateContent = async (params: any) => {
  const res = await fetch('/api/generateContent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `Failed to generate content: ${res.statusText}`);
  }
  return res.json();
};

export default function App() {
  const [mode, setMode] = useState<'character' | 'prop'>('character');
  const [imageModel, setImageModel] = useState('gemini-3.1-flash-lite-image');
  const [referenceImage, setReferenceImage] = useState<{ data: string, mimeType: string } | null>(null);
  const [preProcessPrompt, setPreProcessPrompt] = useState('');
  const [description, setDescription] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationStatus, setGenerationStatus] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [processedImage, setProcessedImage] = useState<string | null>(null);
  const [tPoseImage, setTPoseImage] = useState<string | null>(null);
  const [generatedImage, setGeneratedImage] = useState<string | null>(null);
  const [tiles, setTiles] = useState<string[]>([]);
  const [splitMode, setSplitMode] = useState<'2x2' | '1x4'>('2x2');
  const [upscaleTiles, setUpscaleTiles] = useState(false);
  const [redoTileIndex, setRedoTileIndex] = useState<number | null>(null);
  const [modalImage, setModalImage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const processFile = (file: File) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64String = reader.result as string;
      const base64Data = base64String.split(',')[1];
      setReferenceImage({
        data: base64Data,
        mimeType: file.type
      });
    };
    reader.readAsDataURL(file);
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith('image/')) processFile(file);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
  };

  const handleGenerate = async () => {
    setIsGenerating(true);
    setError(null);
    setGeneratedImage(null);
    setProcessedImage(null);
    setTiles([]);
    setGenerationStatus('Initializing...');

    try {
      let activeReference = referenceImage;

      if (referenceImage && preProcessPrompt.trim()) {
        setGenerationStatus('Pre-processing reference image...');
        const preProcessResponse = await generateContent({
          model: imageModel,
          contents: {
            parts: [
              {
                inlineData: {
                  data: referenceImage.data,
                  mimeType: referenceImage.mimeType
                }
              },
              { text: preProcessPrompt }
            ]
          }
        });

        let preProcessedUrl = null;
        let preProcessedBase64 = null;
        let preProcessedMime = null;
        let preProcessText = null;

        for (const part of preProcessResponse.candidates?.[0]?.content?.parts || []) {
          if (part.inlineData) {
            preProcessedMime = part.inlineData.mimeType || 'image/png';
            preProcessedBase64 = part.inlineData.data;
            preProcessedUrl = `data:${preProcessedMime};base64,${preProcessedBase64}`;
            break;
          } else if (part.text) {
            preProcessText = part.text;
          }
        }

        let preProcessFinishReason = preProcessResponse.candidates?.[0]?.finishReason;
        if (preProcessedUrl && preProcessedBase64 && preProcessedMime) {
          setProcessedImage(preProcessedUrl);
          activeReference = { data: preProcessedBase64, mimeType: preProcessedMime };
        } else {
          throw new Error(preProcessText ? `Pre-processing failed, model returned text: ${preProcessText}` : `Failed to pre-process image. Finish reason: ${preProcessFinishReason || 'Unknown'}`);
        }
      }

      // 2. T-Pose (Character Mode only)
      if (mode === 'character') {
        setGenerationStatus('Rendering T-Pose...');
        const tPoseResponse = await generateContent({
          model: imageModel,
          contents: {
            parts: [
              ...(activeReference ? [{
                inlineData: {
                  data: activeReference.data,
                  mimeType: activeReference.mimeType
                }
              }] : []),
              { text: `Create a high-quality, full-body T-pose render of this ${description || 'character'}. Solid white background, no background noise.` }
            ]
          }
        });

        let tPoseUrl = null;
        let tPoseBase64 = null;
        let tPoseMime = null;
        for (const part of tPoseResponse.candidates?.[0]?.content?.parts || []) {
          if (part.inlineData) {
            tPoseMime = part.inlineData.mimeType || 'image/png';
            tPoseBase64 = part.inlineData.data;
            tPoseUrl = `data:${tPoseMime};base64,${tPoseBase64}`;
            break;
          }
        }
        if (tPoseUrl && tPoseBase64 && tPoseMime) {
          setTPoseImage(tPoseUrl);
          activeReference = { data: tPoseBase64, mimeType: tPoseMime };
        } else {
          throw new Error("Failed to render T-Pose.");
        }
      }

      // 3. Multi-view grid
      let finalDescription = description.trim();
      if (!finalDescription && activeReference) {
        setGenerationStatus('Analyzing object in reference image...');
        try {
          const analysisResponse = await generateContent({
            model: 'gemini-3.6-flash',
            contents: {
              parts: [
                {
                  inlineData: {
                    data: activeReference.data,
                    mimeType: activeReference.mimeType
                  }
                },
                { text: "Describe the main object in this image concisely in 1-2 sentences. Focus on its physical appearance, shape, materials, and key features to help a 3D modeler recreate it." }
              ]
            }
          });
          
          let analysisText = '';
          for (const part of analysisResponse.candidates?.[0]?.content?.parts || []) {
            if (part.text) {
              analysisText += part.text;
            }
          }
          finalDescription = analysisText.trim() || 'A generic object';
          setDescription(finalDescription);
        } catch (err) {
          console.error("Failed to analyze image:", err);
          finalDescription = 'A generic object';
        }
      } else if (!finalDescription) {
        finalDescription = 'A generic object';
      }

      setGenerationStatus('Generating multi-view grid...');
      const prompt = PROMPT_TEMPLATE.replace('{description}', finalDescription);
      
      const parts: any[] = [];
      if (activeReference) {
        parts.push({
          inlineData: {
            data: activeReference.data,
            mimeType: activeReference.mimeType
          }
        });
      }
      parts.push({ text: prompt });

      const response = await generateContent({
        model: imageModel,
        contents: { parts }
      });

      let imageUrl = null;
      let textResponse = null;
      for (const part of response.candidates?.[0]?.content?.parts || []) {
        if (part.inlineData) {
          imageUrl = `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`;
          break;
        } else if (part.text) {
          textResponse = part.text;
        }
      }

      let finishReason = response.candidates?.[0]?.finishReason;
      if (imageUrl) {
        setGenerationStatus('Splitting image into tiles...');
        setGeneratedImage(imageUrl);
        const rows = splitMode === '2x2' ? 2 : 1;
        const cols = splitMode === '2x2' ? 2 : 4;
        const splitTiles = await splitImage(imageUrl, rows, cols);
        setTiles(splitTiles);
        setUpscaleTiles(false); // Reset upscale state for new generated image
      } else {
        throw new Error(textResponse ? `Model returned text instead of image: ${textResponse}` : `No image generated. Finish reason: ${finishReason || 'Unknown'}`);
      }
    } catch (err: any) {
      console.error(err);
      setError(err.message || "An error occurred during generation.");
    } finally {
      setIsGenerating(false);
      setGenerationStatus('');
    }
  };

  const handleUpscaleTiles = async () => {
    if (tiles.length === 0) return;
    setIsGenerating(true);
    setError(null);
    setGenerationStatus('Upscaling and enhancing individual views (this may take a minute)...');
    
    try {
      let activeReference = referenceImage;
      let finalDescription = description.trim() || 'A generic object';

      const finalTiles: string[] = [];
      for (let i = 0; i < tiles.length; i++) {
        setGenerationStatus(`Upscaling view ${i + 1} of ${tiles.length}...`);
        const tileBase64 = tiles[i];
        const tileData = tileBase64.split(',')[1];
        const tileMime = tileBase64.split(';')[0].split(':')[1];

        const upscaleParts: any[] = [
          {
            inlineData: { data: tileData, mimeType: tileMime }
          }
        ];

        if (activeReference) {
          upscaleParts.push({
            inlineData: { data: activeReference.data, mimeType: activeReference.mimeType }
          });
          upscaleParts.push({
            text: `Enhance and upscale the first image (the orthographic view). Use the second image (the original reference) to accurately restore high-resolution details, textures, and materials. Maintain the exact silhouette, pose, and solid white background of the first image. Description: ${finalDescription}`
          });
        } else {
          upscaleParts.push({
            text: `Enhance and upscale this orthographic view. Add high-resolution details and textures. Maintain the exact silhouette, pose, and solid white background. Description: ${finalDescription}`
          });
        }

        try {
          const upscaleRes = await generateContent({
            model: imageModel,
            contents: { parts: upscaleParts }
          });

          let upscaledUrl = null;
          for (const part of upscaleRes.candidates?.[0]?.content?.parts || []) {
            if (part.inlineData) {
              upscaledUrl = `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`;
              break;
            }
          }
          finalTiles.push(upscaledUrl || tileBase64);
        } catch (err) {
          console.error(`Failed to upscale tile ${i}:`, err);
          finalTiles.push(tileBase64);
        }
      }
      setTiles(finalTiles);
      setUpscaleTiles(true); // Mark as upscaled
      
      setToastMessage('Upscaling complete!');
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err: any) {
      console.error(err);
      setError(err.message || "An error occurred during upscaling.");
    } finally {
      setIsGenerating(false);
      setGenerationStatus('');
    }
  };

  const handleRedoTile = async (index: number, orientation: string) => {
    setIsGenerating(true);
    setError(null);
    setGenerationStatus(`Re-generating ${orientation}...`);
    
    try {
      let activeReference = referenceImage;
      let finalDescription = description.trim() || 'A generic object';

      const promptParts: any[] = [];
      if (activeReference) {
        promptParts.push({
          inlineData: { data: activeReference.data, mimeType: activeReference.mimeType }
        });
      }
      promptParts.push({
        text: `Create a precise ORTHOGRAPHIC ${orientation.toUpperCase()} VIEW of this object. Solid white background, no background noise. 1:1 aspect ratio. Maintain 100% consistency with the reference design. Description: ${finalDescription}`
      });

      const response = await generateContent({
        model: imageModel,
        contents: { parts: promptParts }
      });

      let newTileUrl = null;
      for (const part of response.candidates?.[0]?.content?.parts || []) {
        if (part.inlineData) {
          newTileUrl = `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}`;
          break;
        }
      }

      if (newTileUrl) {
        setTiles(prev => {
          const newTiles = [...prev];
          newTiles[index] = newTileUrl as string;
          return newTiles;
        });
        // Reset upscale state since a tile was replaced
        setUpscaleTiles(false);
      } else {
        throw new Error("Failed to re-generate the tile.");
      }
    } catch (err: any) {
      console.error(err);
      setError(err.message || "An error occurred during re-generation.");
    } finally {
      setIsGenerating(false);
      setGenerationStatus('');
      setRedoTileIndex(null);
    }
  };

  const handleDownload = (url: string, filename: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 font-sans selection:bg-indigo-500/30 pb-12">
      <header className="border-b border-zinc-800 bg-zinc-900/50 p-4 sticky top-0 z-10 backdrop-blur-md">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center shadow-lg shadow-indigo-500/20">
              <SplitSquareHorizontal size={18} className="text-white" />
            </div>
            <h1 className="text-xl font-semibold tracking-tight">Nanobanana Multi-View</h1>
          </div>
          <div className="flex items-center gap-3">
            <select
              value={imageModel}
              onChange={(e) => setImageModel(e.target.value)}
              className="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
            >
              <option value="gemini-3.1-flash-lite-image">Gemini 3.1 Flash Lite</option>
              <option value="gemini-3.1-flash-image">Gemini 3.1 Flash</option>
              <option value="gemini-3-pro-image">Gemini 3.0 Pro</option>
            </select>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as 'character' | 'prop')}
              className="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
            >
              <option value="character">Character Mode</option>
              <option value="prop">Prop Mode</option>
            </select>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-4 md:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Controls */}
        <div className="lg:col-span-4 space-y-6">
          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 shadow-sm">
            <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider mb-4">1. Reference Image (Optional)</h2>
            
            <label 
              className="block w-full aspect-video rounded-xl border-2 border-dashed border-zinc-700 hover:border-indigo-500 hover:bg-indigo-500/5 transition-colors cursor-pointer overflow-hidden relative group"
              onDrop={handleDrop}
              onDragOver={handleDragOver}
            >
              <input type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
              {referenceImage ? (
                <>
                  <img src={`data:${referenceImage.mimeType};base64,${referenceImage.data}`} className="w-full h-full object-cover opacity-50 group-hover:opacity-30 transition-opacity" />
                  <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                    <span className="bg-zinc-900/80 text-white px-3 py-1.5 rounded-lg text-sm font-medium backdrop-blur-sm">Replace Image</span>
                  </div>
                </>
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-zinc-500">
                  <Upload size={24} className="mb-2" />
                  <span className="text-sm font-medium">Click or Drop Image</span>
                </div>
              )}
            </label>
          </div>

          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 shadow-sm">
            <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider mb-4">2. Pre-process Image (Optional)</h2>
            <textarea
              value={preProcessPrompt}
              onChange={(e) => setPreProcessPrompt(e.target.value)}
              placeholder="e.g. Turn this sketch into a polished cyberpunk character..."
              className="w-full h-24 bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-sm text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 resize-none"
            />
          </div>

          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 shadow-sm">
            <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider mb-4">3. Object Description (Optional)</h2>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. A futuristic cyber-ninja helmet with glowing blue accents... (Leave blank to auto-detect from image)"
              className="w-full h-32 bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-sm text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 resize-none"
            />
          </div>

          <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 shadow-sm">
            <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider mb-4">4. Grid Layout</h2>
            <div className="flex gap-2">
              <button
                onClick={() => setSplitMode('2x2')}
                className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-medium transition-colors ${splitMode === '2x2' ? 'bg-indigo-500 text-white' : 'bg-zinc-950 text-zinc-400 hover:bg-zinc-800'}`}
              >
                <LayoutGrid size={16} />
                2x2 Grid
              </button>
              <button
                onClick={() => setSplitMode('1x4')}
                className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-medium transition-colors ${splitMode === '1x4' ? 'bg-indigo-500 text-white' : 'bg-zinc-950 text-zinc-400 hover:bg-zinc-800'}`}
              >
                <Columns size={16} />
                1x4 Strip
              </button>
            </div>
          </div>

          <button
            onClick={handleGenerate}
            disabled={isGenerating || (!description && !referenceImage)}
            className="w-full bg-white text-black hover:bg-zinc-200 disabled:bg-zinc-800 disabled:text-zinc-500 py-3.5 rounded-xl font-semibold text-sm transition-colors flex items-center justify-center gap-2 shadow-lg shadow-white/5"
          >
            {isGenerating ? (
              <>
                <Loader2 size={18} className="animate-spin" />
                {generationStatus || 'Generating...'}
              </>
            ) : (
              <>
                <ImageIcon size={18} />
                Generate Multi-View
              </>
            )}
          </button>

          {error && (
            <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-xl text-red-400 text-sm">
              {error}
            </div>
          )}
        </div>

        {/* Right Column: Results */}
        <div className="lg:col-span-8 space-y-6">
          {generatedImage ? (
            <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="space-y-6">
              
              {/* Pre-processed Image */}
              {processedImage && (
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 shadow-sm">
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider">Pre-processed Reference</h2>
                    <button
                      onClick={() => handleDownload(processedImage, 'pre-processed-reference.png')}
                      className="text-zinc-400 hover:text-white transition-colors flex items-center gap-1.5 text-xs font-medium bg-zinc-950 px-3 py-1.5 rounded-md border border-zinc-800"
                    >
                      <Download size={14} /> Download
                    </button>
                  </div>
                  <div 
                    className="relative rounded-xl overflow-hidden border border-zinc-800 group cursor-zoom-in bg-zinc-950 w-48"
                    onClick={() => setModalImage(processedImage)}
                  >
                    <img src={processedImage} alt="Pre-processed Reference" className="w-full h-auto object-contain" />
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
                      <Maximize2 size={24} className="text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow-lg" />
                    </div>
                  </div>
                </div>
              )}

              {/* T-Pose Image */}
              {tPoseImage && (
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 shadow-sm">
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider">T-Pose Render</h2>
                    <button
                      onClick={() => handleDownload(tPoseImage, 't-pose.png')}
                      className="text-zinc-400 hover:text-white transition-colors flex items-center gap-1.5 text-xs font-medium bg-zinc-950 px-3 py-1.5 rounded-md border border-zinc-800"
                    >
                      <Download size={14} /> Download
                    </button>
                  </div>
                  <div 
                    className="relative rounded-xl overflow-hidden border border-zinc-800 group cursor-zoom-in bg-zinc-950 w-48"
                    onClick={() => setModalImage(tPoseImage)}
                  >
                    <img src={tPoseImage} alt="T-Pose Render" className="w-full h-auto object-contain" />
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
                      <Maximize2 size={24} className="text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow-lg" />
                    </div>
                  </div>
                </div>
              )}

              {/* Original Grid */}
              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 shadow-sm">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider">Generated Grid</h2>
                  <button
                    onClick={() => handleDownload(generatedImage, 'multiview-grid.png')}
                    className="text-zinc-400 hover:text-white transition-colors flex items-center gap-1.5 text-xs font-medium bg-zinc-950 px-3 py-1.5 rounded-md border border-zinc-800"
                  >
                    <Download size={14} /> Download Grid
                  </button>
                </div>
                <div 
                  className="relative rounded-xl overflow-hidden border border-zinc-800 group cursor-zoom-in bg-zinc-950"
                  onClick={() => setModalImage(generatedImage)}
                >
                  <img src={generatedImage} alt="Generated Grid" className="w-full h-auto object-contain max-h-[500px] mx-auto" />
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
                    <Maximize2 size={32} className="text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow-lg" />
                  </div>
                </div>
              </div>

              {/* Split Tiles */}
              {tiles.length > 0 && (
                <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 shadow-sm">
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="text-sm font-medium text-zinc-400 uppercase tracking-wider">Split Views</h2>
                    <div className="flex items-center gap-2">
                      {!upscaleTiles && (
                        <button
                          onClick={handleUpscaleTiles}
                          disabled={isGenerating}
                          className="text-white bg-indigo-600 hover:bg-indigo-500 disabled:bg-zinc-800 disabled:text-zinc-500 transition-colors flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-md shadow-sm"
                        >
                          {isGenerating && generationStatus.includes('Upscaling') ? (
                            <><Loader2 size={14} className="animate-spin" /> {generationStatus.replace(/Upscaling view \d+ of \d+\.\.\./, 'Upscaling...')}</>
                          ) : (
                            <>Upscale & Enhance</>
                          )}
                        </button>
                      )}
                      <button
                        onClick={() => {
                          tiles.forEach((tile, i) => handleDownload(tile, `view-${i + 1}.png`));
                        }}
                        className="text-zinc-400 hover:text-white transition-colors flex items-center gap-1.5 text-xs font-medium bg-zinc-950 px-3 py-1.5 rounded-md border border-zinc-800"
                      >
                        <Download size={14} /> Download All Tiles
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    {tiles.map((tile, i) => (
                      <div 
                        key={i} 
                        className="relative rounded-xl overflow-hidden border border-zinc-800 group bg-zinc-950 aspect-square"
                      >
                        <img src={tile} alt={`View ${i + 1}`} className="w-full h-full object-cover cursor-zoom-in" onClick={() => setModalImage(tile)} />
                        
                        <div className="absolute top-2 left-2 bg-zinc-900/80 backdrop-blur text-white text-[10px] font-medium px-2 py-1 rounded shadow-sm z-10 pointer-events-none border border-zinc-700">
                          {['Front View', 'Right Profile', 'Back View', 'Left Profile'][i] || `View ${i + 1}`}
                        </div>

                        {redoTileIndex === i ? (
                          <div className="absolute inset-0 bg-zinc-950/90 backdrop-blur-sm p-3 flex flex-col justify-center gap-2 z-10" onClick={(e) => e.stopPropagation()}>
                            <div className="text-xs text-zinc-300 font-medium text-center mb-1">Select correct view:</div>
                            {['Left Profile', 'Right Profile', 'Front View', 'Back View'].map(view => (
                              <button key={view} onClick={() => handleRedoTile(i, view)} className="text-xs bg-zinc-800 hover:bg-indigo-600 text-white py-1.5 rounded transition-colors">{view}</button>
                            ))}
                            <button onClick={() => setRedoTileIndex(null)} className="text-xs text-zinc-400 hover:text-white mt-1">Cancel</button>
                          </div>
                        ) : (
                          <>
                            <div className="absolute inset-0 pointer-events-none bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center">
                              <Maximize2 size={24} className="text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow-lg" />
                            </div>
                            
                            {/* Redo Button (Top Right) */}
                            <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity z-10">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setRedoTileIndex(i);
                                }}
                                className="p-1.5 bg-black/50 hover:bg-indigo-600 text-white rounded-md backdrop-blur-sm transition-colors"
                                title="Redo this view"
                              >
                                <RefreshCcw size={14} />
                              </button>
                            </div>

                            {/* Download Button (Bottom Right) */}
                            <div className="absolute bottom-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity z-10">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDownload(tile, `view-${i + 1}.png`);
                                }}
                                className="p-1.5 bg-black/50 hover:bg-black/80 text-white rounded-md backdrop-blur-sm transition-colors"
                                title="Download this view"
                              >
                                <Download size={14} />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </motion.div>
          ) : (
            <div className="h-full min-h-[400px] bg-zinc-900/50 border border-zinc-800/50 border-dashed rounded-2xl flex flex-col items-center justify-center text-zinc-500 p-8 text-center">
              <div className="w-16 h-16 rounded-2xl bg-zinc-900 flex items-center justify-center mb-4 shadow-inner border border-zinc-800">
                <ImageIcon size={24} className="text-zinc-600" />
              </div>
              <h3 className="text-zinc-300 font-medium mb-2">No Image Generated Yet</h3>
              <p className="text-sm max-w-md">Upload a reference image or provide a description, then click generate to create a multi-view character sheet.</p>
            </div>
          )}
        </div>
      </main>

      <AnimatePresence>
        {toastMessage && (
          <motion.div
            initial={{ opacity: 0, y: 50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 50 }}
            className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-indigo-600 text-white px-4 py-2 rounded-lg shadow-xl text-sm font-medium z-50 flex items-center gap-2 border border-indigo-500"
          >
            {toastMessage}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {modalImage && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-4 md:p-8 backdrop-blur-sm"
            onClick={() => setModalImage(null)}
          >
            <button className="absolute top-6 right-6 text-zinc-400 hover:text-white transition-colors bg-zinc-900/50 p-2 rounded-full">
              <X size={24} />
            </button>
            <motion.img 
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0.95 }}
              src={modalImage} 
              className="max-w-full max-h-full object-contain rounded-lg shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
