#pragma once
#include <iostream>
#include <string>

inline int Addition(int x, int y) {
	return x + y;
}

inline int Substract(int x, int y) {
	return x - y;
}

inline int Multiply(int x, int y) {
	return x * y;
}

inline int Divide(int x, int y) {
	return x / y;
}

inline std::string Print(std::string text) {
	std::cout << text << std::endl;
	return text;
}
