// Flow++ Built-in GPU Standard Library (Pure OpenCL C99 - no C++ headers)
// Auto-loaded into OpenCL kernels & GPU App Function search.
// Matrix/Buffer ops take clean minimal arguments (store, inputs...); dimensions auto-bind from Matrix/Buffer metadata or CPU Matrix casts.

inline float GpuAdd(float x, float y) {
    return x + y;
}

inline float GpuSub(float x, float y) {
    return x - y;
}

inline float GpuMul(float x, float y) {
    return x * y;
}

inline float GpuDiv(float x, float y) {
    return y != 0.0f ? (x / y) : 0.0f;
}

inline float GpuClamp(float x, float lo, float hi) {
    return fmin(fmax(x, lo), hi);
}

inline float GpuLerp(float a, float b, float t) {
    return a + (b - a) * t;
}

inline float GpuReluScalar(float x) {
    return x > 0.0f ? x : 0.0f;
}

inline float GpuSigmoidScalar(float x) {
    return 1.0f / (1.0f + exp(-x));
}

inline float GpuDot2(float x1, float y1, float x2, float y2) {
    return x1 * x2 + y1 * y2;
}

inline float GpuDot3(float x1, float y1, float z1, float x2, float y2, float z2) {
    return x1 * x2 + y1 * y2 + z1 * z2;
}

inline float GpuDist2(float x1, float y1, float x2, float y2) {
    float dx = x2 - x1;
    float dy = y2 - y1;
    return sqrt(dx * dx + dy * dy);
}

// Internal dimensioned OpenCL C99 kernels (auto-invoked by reduced wrappers below)
inline void __flow_impl_GpuMatMul(__global float* store, __global const float* matA, __global const float* matB, int M, int N, int K) {
    int gid = (int)get_global_id(0);
    int total = M * N;
    if (gid >= total) return;
    int row = gid / N;
    int col = gid % N;
    float sum = 0.0f;
    for (int k = 0; k < K; ++k) {
        sum += matA[row * K + k] * matB[k * N + col];
    }
    store[gid] = sum;
}

inline void __flow_impl_GpuMatTranspose(__global float* store, __global const float* matA, int rows, int cols) {
    int gid = (int)get_global_id(0);
    int total = rows * cols;
    if (gid >= total) return;
    int r = gid / cols;
    int c = gid % cols;
    store[c * rows + r] = matA[gid];
}

inline void __flow_impl_GpuMatAdd(__global float* store, __global const float* matA, __global const float* matB, int len) {
    int gid = (int)get_global_id(0);
    if (gid < len) {
        store[gid] = matA[gid] + matB[gid];
    }
}

inline void __flow_impl_GpuMatSub(__global float* store, __global const float* matA, __global const float* matB, int len) {
    int gid = (int)get_global_id(0);
    if (gid < len) {
        store[gid] = matA[gid] - matB[gid];
    }
}

inline void __flow_impl_GpuMatScale(__global float* store, __global const float* matA, float scalar, int len) {
    int gid = (int)get_global_id(0);
    if (gid < len) {
        store[gid] = matA[gid] * scalar;
    }
}

inline void __flow_impl_GpuSaxpy(__global float* store, float a, __global const float* x, __global const float* y, int len) {
    int gid = (int)get_global_id(0);
    if (gid < len) {
        store[gid] = a * x[gid] + y[gid];
    }
}

inline void __flow_impl_GpuVecMul(__global float* store, __global const float* vecA, __global const float* vecB, int len) {
    int gid = (int)get_global_id(0);
    if (gid < len) {
        store[gid] = vecA[gid] * vecB[gid];
    }
}

inline void __flow_impl_GpuRelu(__global float* store, __global const float* input, int len) {
    int gid = (int)get_global_id(0);
    if (gid < len) {
        float v = input[gid];
        store[gid] = v > 0.0f ? v : 0.0f;
    }
}

inline void __flow_impl_GpuSigmoid(__global float* store, __global const float* input, int len) {
    int gid = (int)get_global_id(0);
    if (gid < len) {
        store[gid] = 1.0f / (1.0f + exp(-input[gid]));
    }
}

#ifdef FLOW_AST_SCAN
// Parallel Matrix Multiplication: store = matA * matB (auto-binds dimensions & casts CPU matrices).
inline void GpuMatMul(__global float* store, __global const float* matA, __global const float* matB);

// Parallel Matrix Transpose: store = transpose(matA) (auto-binds dimensions & casts CPU matrices).
inline void GpuMatTranspose(__global float* store, __global const float* matA);

// Parallel Matrix / Buffer Addition: store = matA + matB (auto-binds length & casts CPU containers).
inline void GpuMatAdd(__global float* store, __global const float* matA, __global const float* matB);

// Parallel Matrix / Buffer Subtraction: store = matA - matB (auto-binds length & casts CPU containers).
inline void GpuMatSub(__global float* store, __global const float* matA, __global const float* matB);

// Parallel Matrix / Buffer Scalar Multiply: store = matA * scalar (auto-binds length).
inline void GpuMatScale(__global float* store, __global const float* matA, float scalar);

// Parallel BLAS SAXPY: store = a * x + y (auto-binds length).
inline void GpuSaxpy(__global float* store, float a, __global const float* x, __global const float* y);

// Parallel Vector Hadamard Product: store = vecA * vecB (auto-binds length).
inline void GpuVecMul(__global float* store, __global const float* vecA, __global const float* vecB);

// Parallel ReLU Activation: store = max(0, input) (auto-binds length).
inline void GpuRelu(__global float* store, __global const float* input);

// Parallel Sigmoid Activation: store = 1 / (1 + exp(-input)) (auto-binds length).
inline void GpuSigmoid(__global float* store, __global const float* input);
#endif
